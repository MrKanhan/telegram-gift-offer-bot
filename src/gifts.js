'use strict';
const { db, log } = require('./db');
const { SEED_COLLECTIONS } = require('./config');
const { floodSeconds } = require('./telegram');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => Math.round(ms * (0.7 + Math.random() * 0.6));

/** USD cents from an upgradedGift, using the configured unit scale. */
function valueCents(gift, settings) {
  const raw = Number(gift.value_usd_amount || 0);
  if (!raw) return 0;
  return Math.round((raw * 100) / settings.valueUnitsPerUsd);
}

function prefixOf(name) {
  const i = String(name).lastIndexOf('-');
  return i > 0 ? name.slice(0, i) : name;
}

/**
 * Decide whether an upgraded gift is a target.
 * Returns { eligible, reason, ownerId, ownerName, cents }.
 */
function evaluateGift(gift, settings, myId) {
  const cents = valueCents(gift, settings);
  const ownerId = gift.owner_id?._ === 'messageSenderUser' ? gift.owner_id.user_id : null;
  const out = { eligible: false, reason: null, ownerId, ownerName: gift.owner_name || '', cents };
  if (gift.is_burned) out.reason = 'burned';
  else if (!gift.owner_id) out.reason = 'owner hidden';
  else if (gift.owner_id._ !== 'messageSenderUser') out.reason = 'owned by a channel';
  else if (gift.owner_address) out.reason = 'held in a TON wallet';
  else if (myId && ownerId === myId) out.reason = 'owned by you';
  else if (gift.resale_parameters) out.reason = 'listed for sale';
  else if (!gift.can_send_purchase_offer) out.reason = 'owner does not accept offers';
  else if (!cents) out.reason = 'no value data';
  else if (cents < settings.minValueUsd * 100) out.reason = `value $${(cents / 100).toFixed(2)} < $${settings.minValueUsd}`;
  else out.eligible = true;
  return out;
}

function saveGift(gift, ev) {
  db.prepare(`
    INSERT INTO gifts (name, prefix, title, number, owner_tg_id, owner_name, value_usd_cents, eligible, skip_reason, checked_at)
    VALUES (@name, @prefix, @title, @number, @owner, @ownerName, @cents, @eligible, @reason, @now)
    ON CONFLICT(name) DO UPDATE SET owner_tg_id=@owner, owner_name=@ownerName, value_usd_cents=@cents,
      eligible=@eligible, skip_reason=@reason, checked_at=@now, title=@title, number=@number`)
    .run({
      name: gift.name, prefix: prefixOf(gift.name), title: gift.title, number: gift.number,
      owner: ev.ownerId, ownerName: ev.ownerName, cents: ev.cents,
      eligible: ev.eligible ? 1 : 0, reason: ev.reason, now: Date.now(),
    });
}

function markGiftIneligible(name, reason) {
  db.prepare('UPDATE gifts SET eligible = 0, skip_reason = ?, checked_at = ? WHERE name = ?').run(reason, Date.now(), name);
}

/** Read collection #1 and the cheapest listing to learn size and floor price. */
async function syncOneCollection(session, prefix, settings) {
  const first = await session.invoke({ _: 'getUpgradedGift', name: `${prefix}-1` });
  const row = {
    prefix, title: first.title,
    regular_gift_id: String(first.regular_gift_id || ''),
    total: first.total_upgraded_count, max: first.max_upgraded_count,
    floorStars: null, floorCents: null, listed: null, now: Date.now(),
  };
  if (row.regular_gift_id && row.regular_gift_id !== '0') {
    try {
      const r = await session.invoke({
        _: 'searchGiftsForResale',
        gift_id: row.regular_gift_id,
        order: { _: 'giftForResaleOrderPrice' },
        for_crafting: false,
        attributes: [],
        offset: '',
        limit: 1,
      });
      row.listed = r.total_count;
      const cheapest = r.gifts?.[0]?.gift;
      if (cheapest) {
        row.floorStars = Number(cheapest.resale_parameters?.star_count || 0) || null;
        row.floorCents = valueCents(cheapest, settings) || null;
      }
    } catch (e) {
      if (floodSeconds(e)) throw e;
    }
  }
  db.prepare(`
    INSERT INTO collections (prefix, title, regular_gift_id, total_upgraded, max_upgraded, floor_stars, floor_usd_cents, listed_count, valid, last_synced, note)
    VALUES (@prefix, @title, @regular_gift_id, @total, @max, @floorStars, @floorCents, @listed, 1, @now, NULL)
    ON CONFLICT(prefix) DO UPDATE SET title=@title, regular_gift_id=@regular_gift_id, total_upgraded=@total,
      max_upgraded=@max, floor_stars=@floorStars, floor_usd_cents=@floorCents, listed_count=@listed,
      valid=1, last_synced=@now, note=NULL`).run(row);
  return row;
}

/**
 * Refresh the collection catalog: seed names, any collections discoverable
 * from Telegram's available gifts, and every collection already stored.
 */
/**
 * Options:
 *  onlyStale     skip collections synced in the last 12 hours
 *  syncedBefore  skip collections synced at or after this time (lets a sync
 *                resume across several short cron runs)
 *  deadline      stop (incomplete) at this time
 *  shouldYield   stop (incomplete) when this returns true
 * Returns { ok, bad, complete }.
 */
async function syncCollections(session, settings, { onlyStale = false, syncedBefore = null, deadline = Infinity, shouldYield = () => false } = {}) {
  const outOfTime = () => Date.now() >= deadline || shouldYield();
  const skipAfter = syncedBefore ?? (onlyStale ? Date.now() - 12 * 3600e3 : Infinity);
  const prefixes = new Set(SEED_COLLECTIONS);
  for (const r of db.prepare('SELECT prefix FROM collections').all()) prefixes.add(r.prefix);

  // Discover collections Telegram currently lists (needs one listed gift to learn the name).
  try {
    const avail = await session.invoke({ _: 'getAvailableGifts' });
    for (const a of avail.gifts || []) {
      if (outOfTime()) break;
      if (!a.resale_count) continue;
      const known = db.prepare('SELECT 1 FROM collections WHERE regular_gift_id = ?').get(String(a.gift.id));
      if (known) continue;
      await sleep(jitter(1500));
      try {
        const r = await session.invoke({
          _: 'searchGiftsForResale', gift_id: a.gift.id, order: { _: 'giftForResaleOrderPrice' },
          for_crafting: false, attributes: [], offset: '', limit: 1,
        });
        const name = r.gifts?.[0]?.gift?.name;
        if (name) prefixes.add(prefixOf(name));
      } catch (e) { if (floodSeconds(e)) throw e; }
    }
  } catch (e) {
    if (floodSeconds(e)) throw e;
    log(session.accountId, 'warn', `Could not list available gifts: ${e.message}`);
  }

  let ok = 0; let bad = 0; let complete = true;
  for (const prefix of prefixes) {
    const existing = db.prepare('SELECT * FROM collections WHERE prefix = ?').get(prefix);
    if (existing && !existing.valid) continue;
    if (existing?.last_synced && existing.last_synced >= skipAfter) continue;
    if (outOfTime()) { complete = false; break; }
    if (session.flooded) {
      if (session.floodUntil > deadline) { complete = false; break; }
      await sleep(session.floodUntil - Date.now());
    }
    try {
      await syncOneCollection(session, prefix, settings);
      ok++;
    } catch (e) {
      if (floodSeconds(e)) { complete = false; if (session.floodUntil > deadline) break; await sleep(session.floodUntil - Date.now()); continue; }
      bad++;
      db.prepare(`INSERT INTO collections (prefix, valid, enabled, note, last_synced) VALUES (?, 0, 0, ?, ?)
        ON CONFLICT(prefix) DO UPDATE SET valid=0, enabled=0, note=excluded.note, last_synced=excluded.last_synced`)
        .run(prefix, e.message, Date.now());
    }
    await sleep(jitter(2000));
  }
  log(session.accountId, 'info', complete
    ? `Collection sync done: ${ok} ok, ${bad} not found`
    : `Collection sync paused: ${ok} ok, ${bad} not found so far (continues next run)`);
  return { ok, bad, complete };
}

module.exports = { evaluateGift, saveGift, markGiftIneligible, syncCollections, syncOneCollection, valueCents, prefixOf, sleep, jitter };
