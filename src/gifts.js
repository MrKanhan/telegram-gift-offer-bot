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
 * knownOwnerId: the user whose profile the gift was read from (username
 * targets); used when Telegram leaves owner_id out of the gift itself.
 * Returns { eligible, reason, ownerId, ownerName, cents }.
 */
function evaluateGift(gift, settings, myId, knownOwnerId = null) {
  const cents = valueCents(gift, settings);
  let ownerId = gift.owner_id?._ === 'messageSenderUser' ? gift.owner_id.user_id : null;
  if (!gift.owner_id && knownOwnerId) ownerId = knownOwnerId;
  const out = { eligible: false, reason: null, ownerId, ownerName: gift.owner_name || '', cents };
  if (gift.is_burned) out.reason = 'burned';
  else if (!gift.owner_id && !knownOwnerId) out.reason = 'owner hidden';
  else if (gift.owner_id && gift.owner_id._ !== 'messageSenderUser') out.reason = 'owned by a channel';
  else if (gift.owner_address) out.reason = 'held in a TON wallet';
  else if (myId && ownerId === myId) out.reason = 'owned by you';
  else if (gift.resale_parameters) out.reason = 'listed for sale';
  else if (!gift.can_send_purchase_offer) out.reason = 'owner does not accept offers';
  else if (!cents) out.reason = 'no value data';
  else if (cents < settings.minValueUsd * 100) out.reason = `value $${(cents / 100).toFixed(2)} < $${settings.minValueUsd}`;
  else out.eligible = true;
  return out;
}

function saveGift(gift, ev, via = null) {
  db.prepare(`
    INSERT INTO gifts (name, prefix, title, number, owner_tg_id, owner_name, value_usd_cents, eligible, skip_reason, checked_at, via)
    VALUES (@name, @prefix, @title, @number, @owner, @ownerName, @cents, @eligible, @reason, @now, @via)
    ON CONFLICT(name) DO UPDATE SET owner_tg_id=@owner, owner_name=@ownerName, value_usd_cents=@cents,
      eligible=@eligible, skip_reason=@reason, checked_at=@now, title=@title, number=@number, via=@via`)
    .run({
      name: gift.name, prefix: prefixOf(gift.name), title: gift.title, number: gift.number,
      owner: ev.ownerId, ownerName: ev.ownerName, cents: ev.cents,
      eligible: ev.eligible ? 1 : 0, reason: ev.reason, now: Date.now(), via,
    });
}

const UPGRADED_ONLY = { exclude_unlimited: true, exclude_upgradable: true, exclude_non_upgradable: true };

/**
 * Upgraded gifts on a user's profile (what the Telegram app shows on the
 * owner's Gifts tab). Returns { total, gifts: [{ received, gift }] }.
 */
async function profileGifts(session, userId, max = 300) {
  const out = []; let offset = ''; let total = 0;
  for (let page = 0; page < 6 && out.length < max; page++) {
    const r = await session.invoke({
      _: 'getReceivedGifts', owner_id: { _: 'messageSenderUser', user_id: userId },
      collection_id: 0, ...UPGRADED_ONLY, offset, limit: 100,
    });
    total = r.total_count;
    for (const g of r.gifts || []) if (g.gift?._ === 'sentGiftUpgraded') out.push({ received: g, gift: g.gift.gift });
    if (!r.next_offset) break;
    offset = r.next_offset;
    await sleep(jitter(800));
  }
  return { total, gifts: out };
}

/** Throw flood limits on, tagged with the step that hit them. */
function rethrowFlood(e, stage) {
  if (floodSeconds(e)) { e.stage = stage; throw e; }
}

/**
 * Check one username target: find the user (skipping the lookup, which
 * Telegram limits tightly, when the Telegram id is already known), then read
 * the upgraded gifts on the profile and save each one; eligible ones become
 * offer candidates. With gifts: false only the user is checked.
 *
 * Returns { result, userId, name, upgraded, eligible, found, error } where
 * result is 'not_found' | 'not_user' | 'error' | 'exist' (gifts not read) |
 * 'gifts' | 'no_gifts', and found lists the eligible gifts.
 * Throws flood limits, with e.stage = 'resolve' (username lookup) or 'gifts'.
 */
async function checkTarget(session, t, settings, { gifts: readGifts = true } = {}) {
  let chat = null;
  if (t.tg_user_id) {
    const known = await session.invoke({ _: 'getUser', user_id: t.tg_user_id }).catch((e) => { rethrowFlood(e, 'gifts'); return null; });
    if (known) chat = { title: t.name || [known.first_name, known.last_name].filter(Boolean).join(' '), type: { _: 'chatTypePrivate', user_id: t.tg_user_id } };
  }
  if (!chat) {
    try {
      chat = await session.invoke({ _: 'searchPublicChat', username: t.username });
    } catch (e) {
      rethrowFlood(e, 'resolve');
      if (/NOT_OCCUPIED|INVALID|not found/i.test(e.message || '')) return { result: 'not_found', error: e.message };
      return { result: 'error', error: e.message };
    }
  }
  if (chat.type?._ !== 'chatTypePrivate') return { result: 'not_user', name: chat.title, error: 'A channel or group, not a person' };
  const userId = chat.type.user_id;
  const name = chat.title;
  if (userId === session.me?.id) return { result: 'not_user', userId, name, error: 'This is your own account' };
  let user;
  try {
    user = await session.invoke({ _: 'getUser', user_id: userId });
  } catch (e) {
    rethrowFlood(e, 'gifts');
    return { result: 'error', userId, name, error: e.message };
  }
  if (user.type?._ !== 'userTypeRegular') return { result: 'not_user', userId, name, error: 'A bot or deleted account' };
  if (!readGifts) return { result: 'exist', userId, name };
  let list;
  try {
    ({ gifts: list } = await profileGifts(session, userId));
  } catch (e) {
    rethrowFlood(e, 'gifts');
    return { result: 'error', userId, name, error: e.message };
  }
  const found = [];
  for (const { gift } of list) {
    const ev = evaluateGift(gift, settings, session.me?.id, userId);
    if (!ev.ownerName) ev.ownerName = name;
    saveGift(gift, ev, 'profile');
    if (ev.eligible) found.push({ name: gift.name, cents: ev.cents });
  }
  return { result: list.length ? 'gifts' : 'no_gifts', userId, name, upgraded: list.length, eligible: found.length, found };
}

/** Save a checkTarget() result on the target row (the engine keeps invalid usernames, marked). */
function saveTargetResult(targetId, r) {
  db.prepare(`UPDATE targets SET status = @status, tg_user_id = COALESCE(@uid, tg_user_id), name = COALESCE(@name, name), upgraded = @upg,
      eligible = @elig, error = @error, checked_at = @now WHERE id = @id`)
    .run({
      status: r.result, uid: r.userId ?? null, name: r.name ?? null, upg: r.upgraded ?? null,
      elig: r.eligible ?? null, error: r.error ?? null, id: targetId, now: Date.now(),
    });
}

/**
 * Canary: does Telegram show this login the gifts on a profile known to have
 * some? While it does not (for example during the hold on a new login), every
 * profile would wrongly look giftless. Returns { ok, error }; throws flood limits.
 */
async function canaryShowsGifts(session, username) {
  try {
    const chat = await session.invoke({ _: 'searchPublicChat', username });
    if (chat.type?._ !== 'chatTypePrivate') throw new Error('not a personal account');
    const r = await session.invoke({
      _: 'getReceivedGifts', owner_id: { _: 'messageSenderUser', user_id: chat.type.user_id },
      collection_id: 0, offset: '', limit: 1,
    });
    return { ok: Number(r.total_count) > 0, error: null };
  } catch (e) {
    if (floodSeconds(e)) throw e;
    return { ok: false, error: e.message };
  }
}

/**
 * Cheapest listing of a gift that can be bought with Stars. Listings that can
 * only be bought with TON are skipped: they are often far below the Stars
 * floor the Telegram app shows. excludeName: our own listing.
 */
async function starsFloor(session, regularGiftId, excludeName = null) {
  let offset = '';
  for (let page = 0; page < 5; page++) {
    const r = await session.invoke({
      _: 'searchGiftsForResale', gift_id: regularGiftId, order: { _: 'giftForResaleOrderPrice' },
      for_crafting: false, attributes: [], offset, limit: 100,
    });
    for (const g of r.gifts || []) {
      const p = g.gift?.resale_parameters;
      if (!p || p.gram_only || !(Number(p.star_count) > 0) || g.gift.name === excludeName) continue;
      return { stars: Number(p.star_count), gift: g.gift, listed: r.total_count };
    }
    if (!r.next_offset) break;
    offset = r.next_offset;
    await sleep(jitter(800));
  }
  return null;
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
      // First page only: the cheapest listing payable in Stars (TON-only listings skipped).
      const r = await session.invoke({
        _: 'searchGiftsForResale',
        gift_id: row.regular_gift_id,
        order: { _: 'giftForResaleOrderPrice' },
        for_crafting: false,
        attributes: [],
        offset: '',
        limit: 50,
      });
      row.listed = r.total_count;
      const cheapest = (r.gifts || []).map((g) => g.gift)
        .find((g) => g?.resale_parameters && !g.resale_parameters.gram_only && Number(g.resale_parameters.star_count) > 0);
      if (cheapest) {
        row.floorStars = Number(cheapest.resale_parameters.star_count) || null;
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

module.exports = {
  evaluateGift, saveGift, markGiftIneligible, syncCollections, syncOneCollection,
  profileGifts, starsFloor, valueCents, prefixOf, sleep, jitter,
  checkTarget, saveTargetResult, canaryShowsGifts,
};
