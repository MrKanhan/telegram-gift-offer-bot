'use strict';
const { db, log, getState, setState } = require('./db');
const { normalizeSettings } = require('./config');
const { floodSeconds } = require('./telegram');
const { evaluateGift, saveGift, markGiftIneligible, syncCollections, profileGifts, starsFloor, sleep, jitter } = require('./gifts');

const TICK_MS = 5000;
const TRACK_EVERY_MS = 3 * 60e3;
const RECHECK_GIFT_MS = 7 * 86400e3;   // don't re-fetch a scanned gift for a week
const CANDIDATE_MAX_AGE_MS = 2 * 86400e3;
const QUEUE_TARGET = 40;               // stop scanning once this many candidates are waiting

const PERMANENT_ERRORS = /STARGIFT_OFFER|RESELL_STARS_TOO|PEER_ID_INVALID|USER_ID_INVALID|PRIVACY|NOT_ALLOWED|STARGIFT_SLUG_INVALID|STARGIFT_NOT_FOUND/i;

function startOfDay(ts = Date.now()) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function endOfDay(ts = Date.now()) { return startOfDay(ts) + 86400e3; }

class Engine {
  /**
   * @param {object} opts
   * @param {boolean} opts.cronMode  true: no timers in this process; work happens
   *   in short runOnce() passes started by the cron job.
   */
  constructor(accountId, session, { cronMode = false } = {}) {
    this.accountId = accountId;
    this.session = session;
    this.cronMode = cronMode;
    this.timer = null;
    this.busy = false;
    const acc = this.account() || {};
    this.status = acc.engine_status || 'stopped';
    this.statusDetail = acc.engine_detail || '';
    this._nextSendAt = Number(acc.next_send_at || 0);
    this.nextScanAt = 0;
    this.lastTrackAt = 0;
    this.syncing = false;
    this.scannedThisRun = 0;
    this.ownCache = null; // our own upgraded gifts, briefly cached

    session.on('message', (m) => this._onMessage(m));
    session.on('messageContent', (u) => this._onMessageContent(u));
    session.on('messageIdChanged', (m, oldId) => {
      db.prepare('UPDATE offers SET message_id = ? WHERE account_id = ? AND chat_id = ? AND message_id = ?')
        .run(m.id, this.accountId, m.chat_id, oldId);
    });
    session.on('ready', () => { this.lastTrackAt = 0; });

    // Status tracking runs whenever Telegram is connected, even with the engine stopped.
    // (In cron mode every cron run tracks instead.)
    this.tracking = false;
    this.ownerCheckedAt = new Map();
    this.trackTimer = cronMode ? null : setInterval(() => this._trackTick(), 30e3);
  }

  // Persisted so the dashboard (and the next cron run) can see them.
  get nextSendAt() { return this._nextSendAt; }
  set nextSendAt(v) {
    this._nextSendAt = v;
    db.prepare('UPDATE accounts SET next_send_at = ? WHERE id = ?').run(v, this.accountId);
  }

  async _trackTick() {
    if (this.tracking || !this.session.ready || this.session.flooded) return;
    if (Date.now() - this.lastTrackAt < TRACK_EVERY_MS) return;
    this.tracking = true;
    this.lastTrackAt = Date.now();
    try {
      await this.trackPending();
      await this.resaleTick();
    } catch (e) {
      if (!floodSeconds(e)) log(this.accountId, 'error', `Tracking error: ${e.message}`);
    } finally { this.tracking = false; }
  }

  /** Run the tracking and resale pass soon (worker mode). */
  kick() { this.lastTrackAt = 0; }

  dispose() {
    this.stop(false);
    if (this.trackTimer) clearInterval(this.trackTimer);
  }

  account() { return db.prepare('SELECT * FROM accounts WHERE id = ?').get(this.accountId); }
  settings() { return normalizeSettings(JSON.parse(this.account()?.settings || '{}')); }
  get running() { return this.cronMode ? !!this.account()?.engine_enabled : !!this.timer; }

  start() {
    if (this.timer || (this.cronMode && this.running)) return;
    db.prepare('UPDATE accounts SET engine_enabled = 1 WHERE id = ?').run(this.accountId);
    this._set('starting', this.cronMode ? 'Waiting for the next cron run' : '');
    this.nextSendAt = Date.now() + 10e3;
    if (!this.cronMode) this.timer = setInterval(() => this._tick(), TICK_MS);
    log(this.accountId, 'info', `Engine started (${this.settings().dryRun ? 'DRY RUN, nothing will be sent' : 'LIVE'})`);
  }

  stop(persist = true) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (persist) {
      this._set('stopped', '');
      db.prepare('UPDATE accounts SET engine_enabled = 0 WHERE id = ?').run(this.accountId);
      log(this.accountId, 'info', 'Engine stopped');
    }
  }

  _set(status, detail = '') {
    this.status = status;
    this.statusDetail = detail;
    db.prepare('UPDATE accounts SET engine_status = ?, engine_detail = ? WHERE id = ?').run(status, detail, this.accountId);
  }

  /**
   * Cron mode: one bounded pass. Tracks pending offers, then keeps scanning and
   * sending due offers until the deadline, or until the dashboard asks for
   * the Telegram session (shouldYield).
   */
  async runOnce({ deadline, shouldYield = () => false }) {
    const s = this.session;
    db.prepare('UPDATE accounts SET last_run_at = ? WHERE id = ?').run(Date.now(), this.accountId);
    if (s.flooded) { this._set('flood_wait', `Telegram rate limit until ${new Date(s.floodUntil).toLocaleTimeString()}`); return; }
    await this.trackPending().catch((e) => { if (!floodSeconds(e)) log(this.accountId, 'error', `Tracking error: ${e.message}`); });
    await this.resaleTick().catch((e) => { if (!floodSeconds(e)) log(this.accountId, 'error', `Resale error: ${e.message}`); });
    if (!this.running) return;

    let settings = this.settings();
    const syncRequested = getState('sync_requested') === '1';
    const stale = !db.prepare('SELECT 1 FROM collections WHERE valid = 1 AND last_synced > ?').get(Date.now() - 24 * 3600e3);
    if (syncRequested || (settings.discovery === 'catalog' && (stale || !this._scanCollections(settings).length))) {
      this._set('syncing', 'Refreshing the gift collection catalog');
      // Resumable: skip collections already refreshed since the request (or in the last 12 h).
      const syncedBefore = syncRequested
        ? Number(getState('sync_started_at') || Date.now())
        : Date.now() - 12 * 3600e3;
      const done = await syncCollections(s, settings, { syncedBefore, deadline: deadline - 30e3, shouldYield }).catch((e) => { if (!floodSeconds(e)) log(this.accountId, 'error', `Sync error: ${e.message}`); return null; });
      if (done?.complete) setState('sync_requested', '0');
    }

    while (Date.now() < deadline - 5e3 && !shouldYield() && this.running) {
      if (s.flooded) { this._set('flood_wait', `Telegram rate limit until ${new Date(s.floodUntil).toLocaleTimeString()}`); break; }
      settings = this.settings();
      const catalog = settings.discovery === 'catalog';
      const collections = catalog ? this._scanCollections(settings) : [];
      try {
        if (Date.now() >= this.nextSendAt) {
          await this.trySend(settings);
          continue;
        }
        const queue = this._candidateCount(settings);
        let scanned = false;
        if (queue < QUEUE_TARGET) {
          if (!catalog) scanned = await this.scanTarget(settings);
          else if (collections.length) { await this.scanOne(settings, collections); scanned = true; }
        }
        if (!scanned && this.nextSendAt > deadline) break; // nothing useful left to do in this run
      } catch (e) {
        if (!floodSeconds(e)) log(this.accountId, 'error', `Engine error: ${e.message}`);
      }
      await sleep(Math.round(settings.scanDelaySec * 1000 * (0.7 + Math.random() * 0.6)));
    }
    if (this.running && !['waiting_stars', 'daily_limit', 'price_too_low', 'flood_wait'].includes(this.status)) {
      this._set('idle', `Next offer around ${new Date(this.nextSendAt).toLocaleTimeString()} · cron`);
    }
  }

  async _tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.session;
      if (!s.ready) { this._set('waiting_telegram', 'Telegram account is not connected'); return; }
      if (s.flooded) { this._set('flood_wait', `Telegram rate limit until ${new Date(s.floodUntil).toLocaleTimeString()}`); return; }
      const settings = this.settings();
      const catalog = settings.discovery === 'catalog';
      const collections = catalog ? this._scanCollections(settings) : [];
      if (catalog) {
        const stale = !db.prepare('SELECT 1 FROM collections WHERE valid = 1 AND last_synced > ?').get(Date.now() - 24 * 3600e3);
        if ((collections.length === 0 || stale) && !this.syncing) {
          this.syncing = true;
          this._set('syncing', 'Refreshing the gift collection catalog');
          try { await syncCollections(s, settings, { onlyStale: collections.length > 0 }); } finally { this.syncing = false; }
          return;
        }
      }

      if (Date.now() >= this.nextSendAt) await this.trySend(settings);
      if (this.status === 'sending') return;

      const queue = this._candidateCount(settings);
      if (queue < QUEUE_TARGET && Date.now() >= this.nextScanAt) {
        if (!catalog) await this.scanTarget(settings);
        else if (collections.length) await this.scanOne(settings, collections);
        this.nextScanAt = Date.now() + Math.round(settings.scanDelaySec * 1000 * (0.7 + Math.random() * 0.8));
      }
    } catch (e) {
      if (!floodSeconds(e)) log(this.accountId, 'error', `Engine error: ${e.message}`);
    } finally {
      this.busy = false;
    }
  }

  _scanCollections(settings) {
    const minCents = settings.collectionFloorMinUsd * 100;
    return db.prepare(`SELECT * FROM collections WHERE enabled = 1 AND valid = 1 AND total_upgraded > 0`).all()
      .filter((c) => {
        const floorFromStars = c.floor_stars ? c.floor_stars * settings.starUsdRate * 100 : 0;
        const floor = Math.max(c.floor_usd_cents || 0, floorFromStars);
        return floor >= minCents;
      });
  }

  // ------------------------------------------------------------------ scanning
  async scanOne(settings, collections) {
    const s = this.session;
    let name = null; let coll = null;
    for (let tries = 0; tries < 8 && !name; tries++) {
      coll = collections[Math.floor(Math.random() * collections.length)];
      const n = 1 + Math.floor(Math.random() * coll.total_upgraded);
      const candidate = `${coll.prefix}-${n}`;
      const seen = db.prepare('SELECT checked_at FROM gifts WHERE name = ?').get(candidate);
      if (!seen || Date.now() - seen.checked_at > RECHECK_GIFT_MS) name = candidate;
    }
    if (!name) return;
    this._set('scanning', `Checking ${name}`);
    let gift;
    try {
      gift = await s.invoke({ _: 'getUpgradedGift', name });
    } catch (e) {
      if (!floodSeconds(e)) db.prepare(`INSERT INTO gifts (name, prefix, eligible, skip_reason, checked_at) VALUES (?, ?, 0, ?, ?)
        ON CONFLICT(name) DO UPDATE SET eligible=0, skip_reason=excluded.skip_reason, checked_at=excluded.checked_at`)
        .run(name, coll.prefix, `lookup failed: ${e.message}`, Date.now());
      return;
    }
    const ev = evaluateGift(gift, settings, s.me?.id);
    saveGift(gift, ev);
    db.prepare('UPDATE collections SET scanned_count = scanned_count + 1, eligible_count = eligible_count + ? WHERE prefix = ?')
      .run(ev.eligible ? 1 : 0, coll.prefix);
    this.scannedThisRun++;
    if (ev.eligible) log(this.accountId, 'info', `Found target ${name} worth $${(ev.cents / 100).toFixed(2)} (owner ${ev.ownerName || ev.ownerId})`);
    if (settings.saveCatalogOwners) await this._saveCatalogOwner(gift, ev);
  }

  /**
   * Save the owner Telegram shows on a gift's page to Username targets
   * (source "catalog"). The user comes from TDLib's local cache, filled by
   * getUpgradedGift, so this costs no extra username lookup. The Telegram id
   * is saved too, so the owner counts as valid right away.
   */
  async _saveCatalogOwner(gift, ev) {
    const uid = ev.ownerId;
    if (!uid || uid === this.session.me?.id || gift.owner_address || gift.owner_id?._ !== 'messageSenderUser') return;
    const user = await this.session.invoke({ _: 'getUser', user_id: uid }).catch(() => null);
    const username = user?.type?._ === 'userTypeRegular' ? user.usernames?.active_usernames?.[0] : null;
    if (!username) return;
    const name = ev.ownerName || [user.first_name, user.last_name].filter(Boolean).join(' ');
    db.prepare(`INSERT OR IGNORE INTO targets (account_id, username, tg_user_id, name, source, created_at)
      VALUES (?, ?, ?, ?, 'catalog', ?)`).run(this.accountId, username.toLowerCase(), uid, name, Date.now());
  }

  _candidateSql(settings) {
    return `
      FROM gifts g
      WHERE g.eligible = 1
        AND g.value_usd_cents >= @minCents
        AND g.checked_at > @freshAfter
        AND g.owner_tg_id IS NOT NULL
        AND g.owner_tg_id != @me
        AND NOT EXISTS (SELECT 1 FROM blocked_gifts b WHERE b.account_id = @acc AND b.gift_name = g.name)
        AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.account_id = @acc AND o.gift_name = g.name AND o.dry_run = @dry
                        AND (o.status IN ('pending','sending','accepted','dry_run') OR o.sent_at > @cooldownAfter))
        AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.gift_name = g.name AND o.dry_run = 0 AND o.status IN ('pending','sending'))
        AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.account_id = @acc AND o.owner_tg_id = g.owner_tg_id AND o.dry_run = @dry
                        AND (o.status IN ('pending','sending') OR (o.status != 'failed' AND o.sent_at > @cooldownAfter)))
        AND (SELECT COUNT(*) FROM offers o WHERE o.account_id = @acc AND o.owner_tg_id = g.owner_tg_id
               AND o.dry_run = @dry AND o.status != 'failed') < @maxPerOwner`;
  }

  _candidateParams(settings) {
    return {
      acc: this.accountId,
      me: this.session.me?.id || 0,
      minCents: Math.round(settings.minValueUsd * 100),
      freshAfter: Date.now() - CANDIDATE_MAX_AGE_MS,
      cooldownAfter: Date.now() - settings.regiftCooldownHours * 3600e3,
      dry: settings.dryRun ? 1 : 0,
      maxPerOwner: settings.maxOffersPerOwner,
    };
  }

  _candidateCount(settings) {
    return db.prepare(`SELECT COUNT(*) AS n ${this._candidateSql(settings)}`).get(this._candidateParams(settings)).n;
  }

  _pickCandidate(settings) {
    return db.prepare(`SELECT g.* ${this._candidateSql(settings)} ORDER BY g.value_usd_cents DESC LIMIT 1`)
      .get(this._candidateParams(settings));
  }

  // ------------------------------------------------------------------- budget
  budget(settings) {
    const acc = this.account();
    const balance = this.session.balance ?? acc.star_balance ?? 0;
    const pending = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(price_stars),0) AS stars FROM offers WHERE account_id = ? AND status IN ('pending','sending') AND dry_run = 0").get(this.accountId);
    // If Telegram does not hold the Stars while an offer is open, keep our own
    // reserve so that every pending offer can still be paid if accepted.
    // Until we know (escrow_mode 'unknown') we reserve, to be safe.
    const reserved = acc.escrow_mode === 'telegram' ? 0 : pending.stars;
    const available = balance - reserved;
    return {
      balance, reserved, available, pendingCount: pending.n, pendingStars: pending.stars,
      escrowMode: acc.escrow_mode, offersAffordable: Math.max(0, Math.floor(available / settings.priceStars)),
    };
  }

  sentToday(settings) {
    return db.prepare("SELECT COUNT(*) AS n FROM offers WHERE account_id = ? AND dry_run = ? AND status != 'failed' AND sent_at >= ?")
      .get(this.accountId, settings.dryRun ? 1 : 0, startOfDay()).n;
  }

  /** Spread the remaining daily offers evenly over what is left of the day. */
  _scheduleNext(settings) {
    const remaining = settings.dailyLimit - this.sentToday(settings);
    const now = Date.now();
    if (remaining <= 0) {
      this.nextSendAt = endOfDay() + Math.round(Math.random() * 15 * 60e3);
      return;
    }
    const interval = (endOfDay() - now) / remaining;
    const delay = Math.max(settings.minGapSec * 1000, interval * (0.5 + Math.random()));
    this.nextSendAt = now + Math.round(delay);
  }

  // ------------------------------------------------------------------ sending
  async trySend(settings) {
    const s = this.session;
    if (settings.dailyLimit - this.sentToday(settings) <= 0) {
      this._scheduleNext(settings);
      this._set('daily_limit', `Daily limit reached. Next offer after ${new Date(this.nextSendAt).toLocaleString()}`);
      return;
    }
    const minPrice = s.options.gift_resale_star_count_min;
    if (minPrice && settings.priceStars < minPrice) {
      this._set('price_too_low', `Telegram's minimum offer is ${minPrice} Stars; your price is ${settings.priceStars}`);
      this.nextSendAt = Date.now() + 10 * 60e3;
      return;
    }
    if (!settings.dryRun) {
      await s.refreshBalance().catch(() => {});
      const b = this.budget(settings);
      if (b.available < settings.priceStars) {
        this._set('waiting_stars', `Need ${settings.priceStars} Stars, ${b.available} available (${b.balance} balance, ${b.reserved} reserved for pending offers)`);
        this.nextSendAt = Date.now() + 5 * 60e3;
        return;
      }
    }

    const cand = this._pickCandidate(settings);
    if (!cand) { this._set('searching', 'Looking for gifts that match the filters'); this.nextSendAt = Date.now() + 30e3; return; }

    this._set('sending', `Checking ${cand.name} before sending`);
    // Re-check the gift right before offering: owner, sale status and value may have changed.
    // A gift found on a profile is re-read from that profile: a lookup by name can hide the owner.
    let gift; let ev;
    try {
      if (cand.via === 'profile') {
        const { gifts } = await profileGifts(s, cand.owner_tg_id);
        gift = gifts.find((x) => x.gift.name === cand.name)?.gift;
        if (!gift) {
          markGiftIneligible(cand.name, "no longer on the owner's profile");
          this.nextSendAt = Date.now() + 5e3; return;
        }
        ev = evaluateGift(gift, settings, s.me?.id, cand.owner_tg_id);
        if (!ev.ownerName) ev.ownerName = cand.owner_name || '';
        saveGift(gift, ev, 'profile');
      } else {
        gift = await s.invoke({ _: 'getUpgradedGift', name: cand.name });
        ev = evaluateGift(gift, settings, s.me?.id);
        saveGift(gift, ev);
      }
    } catch (e) {
      if (!floodSeconds(e)) markGiftIneligible(cand.name, `lookup failed: ${e.message}`);
      this.nextSendAt = Date.now() + 5e3; return;
    }
    if (!ev.eligible) { this.nextSendAt = Date.now() + 5e3; return; }

    const ownerId = ev.ownerId;
    const ownerCount = db.prepare("SELECT COUNT(*) AS n FROM offers WHERE account_id = ? AND owner_tg_id = ? AND dry_run = ? AND status != 'failed'")
      .get(this.accountId, ownerId, settings.dryRun ? 1 : 0).n;
    if (ownerCount >= settings.maxOffersPerOwner) { this.nextSendAt = Date.now() + 5e3; return; }

    let paidMessageStars = 0;
    try {
      const full = await s.invoke({ _: 'getUserFullInfo', user_id: ownerId });
      paidMessageStars = Number(full.outgoing_paid_message_star_count || 0);
    } catch (e) {
      if (floodSeconds(e)) return;
    }
    if (paidMessageStars > 0 && settings.skipPaidMessageUsers) {
      markGiftIneligible(cand.name, `owner charges ${paidMessageStars} Stars per message`);
      this.nextSendAt = Date.now() + 5e3;
      return;
    }

    const base = {
      acc: this.accountId, name: gift.name, title: gift.title, number: gift.number, owner: ownerId,
      ownerName: ev.ownerName, price: settings.priceStars, rate: settings.starUsdRate, cents: ev.cents, now: Date.now(),
    };
    const insert = db.prepare(`INSERT INTO offers (account_id, gift_name, gift_title, gift_number, owner_tg_id, owner_name,
        price_stars, star_usd_rate, value_cents_offer, status, dry_run, sent_at, expires_at)
      VALUES (@acc, @name, @title, @number, @owner, @ownerName, @price, @rate, @cents, @status, @dry, @now, @expires)`);

    if (settings.dryRun) {
      insert.run({ ...base, status: 'dry_run', dry: 1, expires: null });
      log(this.accountId, 'info', `[dry run] Would offer ${settings.priceStars} Stars for ${gift.name} ($${(ev.cents / 100).toFixed(2)}) to ${ev.ownerName || ownerId}`);
      this._scheduleNext(settings);
      this._set('idle', `Next offer around ${new Date(this.nextSendAt).toLocaleTimeString()}`);
      return;
    }

    const durationSec = settings.offerDurationHours * 3600;
    const { lastInsertRowid: offerId } = insert.run({ ...base, status: 'sending', dry: 0, expires: Date.now() + durationSec * 1000 });
    const balanceBefore = s.balance;
    try {
      await s.invoke({
        _: 'sendGiftPurchaseOffer',
        owner_id: { _: 'messageSenderUser', user_id: ownerId },
        gift_name: gift.name,
        price: { _: 'giftResalePriceStar', star_count: settings.priceStars },
        duration: durationSec,
        paid_message_star_count: paidMessageStars,
      });
      db.prepare("UPDATE offers SET status = 'pending' WHERE id = ?").run(offerId);
      log(this.accountId, 'info', `Offered ${settings.priceStars} Stars for ${gift.name} ($${(ev.cents / 100).toFixed(2)}) to ${ev.ownerName || ownerId}`);
      this._detectEscrow(balanceBefore, settings).catch(() => {});
    } catch (e) {
      const msg = e.message || String(e);
      db.prepare("UPDATE offers SET status = 'failed', error = ?, resolved_at = ? WHERE id = ?").run(msg, Date.now(), offerId);
      if (PERMANENT_ERRORS.test(msg)) {
        db.prepare('INSERT OR REPLACE INTO blocked_gifts (account_id, gift_name, reason, created_at) VALUES (?, ?, ?, ?)')
          .run(this.accountId, gift.name, msg, Date.now());
      }
      if (/BALANCE_TOO_LOW|not enough/i.test(msg)) this.nextSendAt = Date.now() + 5 * 60e3;
      log(this.accountId, 'warn', `Offer for ${gift.name} failed: ${msg}`);
      if (floodSeconds(e)) return;
    }
    this._scheduleNext(settings);
    this._set('idle', `Next offer around ${new Date(this.nextSendAt).toLocaleTimeString()}`);
  }

  /** Learn whether Telegram holds the Stars while an offer is open. */
  async _detectEscrow(balanceBefore, settings) {
    const acc = this.account();
    if (acc.escrow_mode !== 'unknown' || balanceBefore == null) return;
    await sleep(5000);
    const after = await this.session.refreshBalance();
    if (after == null) return;
    const mode = balanceBefore - after >= settings.priceStars ? 'telegram' : 'none';
    db.prepare('UPDATE accounts SET escrow_mode = ? WHERE id = ?').run(mode, this.accountId);
    log(this.accountId, 'info', mode === 'telegram'
      ? 'Telegram holds the Stars while an offer is open; budget uses the live balance.'
      : 'Telegram does not hold Stars for open offers; the bot reserves Stars for each pending offer itself.');
  }

  // ----------------------------------------------------------------- tracking
  _offerForMessage(chatId, messageId) {
    return db.prepare('SELECT * FROM offers WHERE account_id = ? AND chat_id = ? AND message_id = ?').get(this.accountId, chatId, messageId);
  }

  _onMessage(m) {
    const c = m.content || {};
    if (c._ === 'messageUpgradedGiftPurchaseOffer' && m.is_outgoing && c.gift?.name) {
      const offer = db.prepare("SELECT * FROM offers WHERE account_id = ? AND gift_name = ? AND dry_run = 0 AND status IN ('sending','pending') AND message_id IS NULL ORDER BY id DESC LIMIT 1")
        .get(this.accountId, c.gift.name);
      if (offer) {
        db.prepare('UPDATE offers SET chat_id = ?, message_id = ?, expires_at = COALESCE(?, expires_at) WHERE id = ?')
          .run(m.chat_id, m.id, c.expiration_date ? c.expiration_date * 1000 : null, offer.id);
        this._applyState(offer.id, c.state).catch(() => {});
      }
      return;
    }
    // A separate "offer declined/expired" notice, if Telegram sends one.
    if (/^messageUpgradedGiftPurchaseOffer.+/.test(c._ || '') && c.gift?.name) {
      const offer = db.prepare("SELECT * FROM offers WHERE account_id = ? AND gift_name = ? AND status = 'pending' AND dry_run = 0 ORDER BY id DESC LIMIT 1")
        .get(this.accountId, c.gift.name);
      if (offer && /Reject|Declin/i.test(c._)) this._resolve(offer, c.was_expired ? 'expired' : 'rejected');
      if (offer && /Accept/i.test(c._)) this._markAccepted(offer).catch(() => {});
      return;
    }
    // The bought gift arriving in our account also means "accepted".
    if (c._ === 'messageUpgradedGift' && c.gift?.name && !m.is_outgoing) {
      // Bought through an offer, the bot's or one sent by hand in the Telegram app: track it for resale.
      if (c.origin?._ === 'upgradedGiftOriginOffer') {
        const p = c.origin.price;
        const inStars = p?._ === 'giftResalePriceStar';
        this._recordHolding({
          name: c.gift.name, title: c.gift.title, receivedGiftId: c.received_gift_id || null,
          buyStars: inStars ? Number(p.star_count) || 0 : 0, note: inStars ? null : 'Paid in TON',
          sellerId: c.sender_id?._ === 'messageSenderUser' ? c.sender_id.user_id : null,
          boughtAt: m.date ? m.date * 1000 : Date.now(),
        });
      }
      const offer = db.prepare("SELECT * FROM offers WHERE account_id = ? AND gift_name = ? AND status = 'pending' AND dry_run = 0 ORDER BY id DESC LIMIT 1")
        .get(this.accountId, c.gift.name);
      if (offer) this._markAccepted(offer, c.gift).catch(() => {});
    }
  }

  _onMessageContent(u) {
    const offer = this._offerForMessage(u.chat_id, u.message_id);
    if (offer && u.new_content?.state) this._applyState(offer.id, u.new_content.state).catch(() => {});
  }

  async _applyState(offerId, state) {
    const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
    if (!offer || !state || !['pending', 'sending'].includes(offer.status)) return;
    if (state._ === 'giftPurchaseOfferStateAccepted') await this._markAccepted(offer);
    else if (state._ === 'giftPurchaseOfferStateRejected') {
      const expired = offer.expires_at && Date.now() >= offer.expires_at - 60e3;
      this._resolve(offer, expired ? 'expired' : 'rejected');
    }
  }

  _resolve(offer, status) {
    const r = db.prepare("UPDATE offers SET status = ?, resolved_at = ? WHERE id = ? AND status IN ('pending','sending')").run(status, Date.now(), offer.id);
    if (r.changes) log(this.accountId, 'info', `Offer for ${offer.gift_name} ${status}`);
  }

  /** Record the gift's value at the time we bought it, as the profit basis. */
  async _markAccepted(offer, giftObj) {
    const settings = this.settings();
    let cents = null;
    try {
      const gift = giftObj || await this.session.invoke({ _: 'getUpgradedGift', name: offer.gift_name });
      cents = Math.round((Number(gift.value_usd_amount || 0) * 100) / settings.valueUnitsPerUsd) || null;
    } catch { /* keep offer-time value */ }
    const r = db.prepare(`UPDATE offers SET status = 'accepted', resolved_at = ?, value_cents_accept = COALESCE(?, value_cents_offer)
      WHERE id = ? AND status IN ('pending','sending')`).run(Date.now(), cents, offer.id);
    if (r.changes) {
      const v = (cents ?? offer.value_cents_offer ?? 0) / 100;
      log(this.accountId, 'info', `ACCEPTED: bought ${offer.gift_name} for ${offer.price_stars} Stars, worth $${v.toFixed(2)}`);
      this._recordHolding({
        name: offer.gift_name, title: offer.gift_title, buyStars: offer.price_stars,
        offerId: offer.id, sellerId: offer.owner_tg_id, boughtAt: Date.now(),
      });
    }
  }

  /**
   * Catch up on anything missed while offline: poll pending offers.
   * getMessage reads TDLib's local database (cheap). Network lookups of the
   * gift owner are limited: only for expired offers, or every 30 minutes for
   * offers whose service message was never seen, and at most a few per pass.
   */
  async trackPending() {
    const s = this.session;
    const pending = db.prepare("SELECT * FROM offers WHERE account_id = ? AND status IN ('pending','sending') AND dry_run = 0").all(this.accountId);
    let ownerLookups = 0;
    for (const o of pending) {
      if (s.flooded || !s.ready) return;
      try {
        if (o.chat_id && o.message_id) {
          const m = await s.invoke({ _: 'getMessage', chat_id: o.chat_id, message_id: o.message_id }).catch(() => null);
          if (m?.content?.state) await this._applyState(o.id, m.content.state);
        }
        const fresh = db.prepare('SELECT status FROM offers WHERE id = ?').get(o.id);
        if (!['pending', 'sending'].includes(fresh.status)) { this.ownerCheckedAt.delete(o.id); continue; }
        const pastExpiry = o.expires_at && Date.now() > o.expires_at + 60e3;
        const lastCheck = this.ownerCheckedAt.get(o.id) || 0;
        const wantOwnerCheck = pastExpiry || (!o.message_id && Date.now() - lastCheck > 30 * 60e3);
        if (!wantOwnerCheck || ownerLookups >= 8) continue;
        ownerLookups++;
        this.ownerCheckedAt.set(o.id, Date.now());
        // Ownership is the ground truth: if the gift is now in our account, it was accepted.
        // (Our own gift list, not a lookup by name: that can hide the owner.)
        const mine = (await this._ownGifts()).get(o.gift_name);
        if (mine) await this._markAccepted(o, mine.gift);
        else if (pastExpiry) this._resolve(o, 'expired');
        await sleep(1500);
      } catch (e) {
        if (floodSeconds(e)) return;
      }
    }
  }

  // --------------------------------------------------------- username targets
  /**
   * Check the next imported username: resolve it, read the upgraded gifts on
   * the profile and store each one; eligible ones become offer candidates.
   * The result is saved, so a username is never checked twice (until requeued).
   * Returns true if Telegram was asked about a username.
   */
  async scanTarget(settings) {
    const s = this.session;
    const t = db.prepare("SELECT * FROM targets WHERE account_id = ? AND status = 'pending' ORDER BY id LIMIT 1").get(this.accountId);
    if (!t) {
      if (this.status !== 'sending') this._set('searching', 'All usernames checked. Import more under Username targets.');
      return false;
    }
    if (!await this._canaryOk(settings)) return false;
    this._set('scanning', `Checking @${t.username}`);
    const done = (f) => db.prepare(`UPDATE targets SET status = @status, tg_user_id = @uid, name = @name, upgraded = @upg,
        eligible = @elig, error = @error, checked_at = @now WHERE id = @id`)
      .run({ uid: null, name: null, upg: null, elig: null, error: null, ...f, id: t.id, now: Date.now() });

    let chat;
    // "Check on Telegram" already resolved this username: use the saved user id
    // and skip the lookup, which Telegram limits tightly.
    if (t.tg_user_id) {
      const known = await s.invoke({ _: 'getUser', user_id: t.tg_user_id }).catch(() => null);
      if (known) chat = { title: t.name || [known.first_name, known.last_name].filter(Boolean).join(' '), type: { _: 'chatTypePrivate', user_id: t.tg_user_id } };
    }
    if (!chat) {
      try {
        chat = await s.invoke({ _: 'searchPublicChat', username: t.username });
      } catch (e) {
        if (floodSeconds(e)) return false; // stays pending; the session waits out the limit
        done({ status: /NOT_OCCUPIED|INVALID|not found/i.test(e.message) ? 'not_found' : 'error', error: e.message });
        return true;
      }
    }
    if (chat.type?._ !== 'chatTypePrivate') { done({ status: 'not_user', name: chat.title, error: 'A channel or group, not a person' }); return true; }
    const userId = chat.type.user_id;
    if (userId === s.me?.id) { done({ status: 'not_user', uid: userId, name: chat.title, error: 'This is your own account' }); return true; }
    try {
      const user = await s.invoke({ _: 'getUser', user_id: userId });
      if (user.type?._ !== 'userTypeRegular') { done({ status: 'not_user', uid: userId, name: chat.title, error: 'A bot or deleted account' }); return true; }
      const { gifts } = await profileGifts(s, userId);
      let elig = 0;
      for (const { gift } of gifts) {
        const ev = evaluateGift(gift, settings, s.me?.id, userId);
        if (!ev.ownerName) ev.ownerName = chat.title;
        saveGift(gift, ev, 'profile');
        if (ev.eligible) {
          elig++;
          log(this.accountId, 'info', `Found target ${gift.name} worth $${(ev.cents / 100).toFixed(2)} on @${t.username}'s profile`);
        }
      }
      done({ status: gifts.length ? 'gifts' : 'no_gifts', uid: userId, name: chat.title, upg: gifts.length, elig });
    } catch (e) {
      if (floodSeconds(e)) return false;
      done({ status: 'error', uid: userId, name: chat.title, error: e.message });
    }
    return true;
  }

  /**
   * Optional canary: a username whose profile is known to show gifts. While
   * Telegram shows this login no gifts on it (for example during the hold on
   * a new login), checking usernames would wrongly record them as giftless.
   */
  async _canaryOk(settings) {
    const name = settings.canaryUsername;
    if (!name) return true;
    const key = `canary:${this.accountId}`;
    let c = null;
    try { c = JSON.parse(getState(key) || 'null'); } catch { c = null; }
    if (!c || c.name !== name || Date.now() - c.at > 30 * 60e3) {
      const s = this.session;
      try {
        const chat = await s.invoke({ _: 'searchPublicChat', username: name });
        if (chat.type?._ !== 'chatTypePrivate') throw new Error('not a personal account');
        const r = await s.invoke({
          _: 'getReceivedGifts', owner_id: { _: 'messageSenderUser', user_id: chat.type.user_id },
          collection_id: 0, offset: '', limit: 1,
        });
        c = { name, at: Date.now(), ok: Number(r.total_count) > 0, error: null };
      } catch (e) {
        if (floodSeconds(e)) return false;
        c = { name, at: Date.now(), ok: false, error: e.message };
      }
      setState(key, JSON.stringify(c));
      if (!c.ok) {
        log(this.accountId, 'warn', c.error
          ? `Canary @${name} could not be checked: ${c.error}`
          : `Canary @${name} shows no gifts to this login: username checks are paused, retrying every 30 minutes`);
      }
    }
    if (!c.ok) {
      this._set('gifts_hidden', c.error
        ? `Canary @${name}: ${c.error}. Fix it in the account settings.`
        : `Telegram shows this login no gifts on @${name}'s profile, so username checks are paused. Retrying every 30 minutes.`);
    }
    return c.ok;
  }

  // ------------------------------------------------------------------- resale
  /** A gift bought through an accepted offer: remember it for resale and profit. */
  _recordHolding({ name, title = null, receivedGiftId = null, buyStars, offerId = null, sellerId = null, boughtAt = Date.now(), note = null }) {
    const open = db.prepare("SELECT id FROM holdings WHERE account_id = ? AND gift_name = ? AND status IN ('waiting','listed','kept') ORDER BY id DESC LIMIT 1")
      .get(this.accountId, name);
    if (open) {
      db.prepare('UPDATE holdings SET received_gift_id = COALESCE(received_gift_id, ?), offer_id = COALESCE(offer_id, ?), seller_tg_id = COALESCE(seller_tg_id, ?) WHERE id = ?')
        .run(receivedGiftId, offerId, sellerId, open.id);
      return;
    }
    const settings = this.settings();
    db.prepare(`INSERT INTO holdings (account_id, gift_name, gift_title, received_gift_id, offer_id, seller_tg_id, buy_stars, star_usd_rate, bought_at, status, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`)
      .run(this.accountId, name, title, receivedGiftId, offerId, sellerId, buyStars, settings.starUsdRate, boughtAt, note);
    log(this.accountId, 'info', settings.autoRelist
      ? `Bought ${name} for ${buyStars} Stars. It will be listed ${settings.relistDiscountPct}% below the cheapest Stars listing as soon as Telegram allows.`
      : `Bought ${name} for ${buyStars} Stars. Turn on auto-sell in the account settings, or use Resale → List now.`);
    this.kick();
  }

  /** Our own upgraded gifts by name: { rgid, gift, nextResaleAt }. Cached briefly. */
  async _ownGifts(maxAgeMs = 60e3) {
    if (this.ownCache && Date.now() - this.ownCache.at < maxAgeMs) return this.ownCache.map;
    const s = this.session;
    const map = new Map();
    const { gifts } = await profileGifts(s, s.me.id, 600);
    for (const { received, gift } of gifts) {
      map.set(gift.name, { rgid: received.received_gift_id, gift, nextResaleAt: Number(received.next_resale_date || 0) * 1000 });
    }
    this.ownCache = { at: Date.now(), map };
    return map;
  }

  /**
   * Resale pass. Runs with status tracking, also while the engine is stopped:
   * record sales of bought gifts, then list the ones that are due.
   */
  async resaleTick(settings = this.settings()) {
    const s = this.session;
    if (!s.ready || s.flooded || !s.me) return;
    const open = db.prepare("SELECT * FROM holdings WHERE account_id = ? AND status IN ('waiting','listed','kept')").all(this.accountId);
    if (!open.length) return;
    await this._trackSales(open);
    // Auto-sell lists only gifts bought after it was turned on; "List now" sets force_list.
    const since = settings.autoRelist ? Number(settings.autoRelistSince || 0) : Infinity;
    const due = db.prepare("SELECT * FROM holdings WHERE account_id = ? AND status = 'waiting' AND (next_try_at IS NULL OR next_try_at <= ?)")
      .all(this.accountId, Date.now())
      .filter((h) => h.force_list || h.bought_at >= since);
    if (!due.length) return;
    const own = await this._ownGifts(0);
    for (const h of due) {
      if (s.flooded) return;
      await this._listHolding(h, own.get(h.gift_name), settings);
      await sleep(jitter(1500));
    }
  }

  /** List one bought gift: the cheapest Stars listing of the same gift, minus relistDiscountPct. */
  async _listHolding(h, own, settings) {
    const s = this.session;
    const now = Date.now();
    const upd = (sql, ...args) => db.prepare(`UPDATE holdings SET ${sql} WHERE id = ?`).run(...args, h.id);
    if (!own) {
      // Not in this account (yet): the transfer may still be on its way, or it was sold or sent on by hand.
      if (now - h.bought_at > 6 * 3600e3) {
        upd("status = 'gone', note = ?", 'No longer in this account');
        log(this.accountId, 'warn', `${h.gift_name} is no longer in this account; it will not be listed`);
      } else upd('next_try_at = ?, note = ?', now + 10 * 60e3, 'Waiting for the gift to show up in this account');
      return;
    }
    const rp = own.gift.resale_parameters;
    if (rp) {
      upd("status = 'listed', list_stars = ?, listed_at = ?, received_gift_id = ?, note = ?",
        rp.gram_only ? null : Number(rp.star_count) || null, now, own.rgid, 'Listed outside the bot');
      return;
    }
    if (own.gift.uses_on_chain_resale) {
      upd("status = 'failed', note = ?", 'This gift resells on the TON blockchain; list it in the Telegram app');
      return;
    }
    if (own.nextResaleAt > now) {
      upd('next_try_at = ?, received_gift_id = ?, note = ?', own.nextResaleAt + 60e3, own.rgid,
        `Telegram allows resale from ${new Date(own.nextResaleAt).toLocaleString()}`);
      return;
    }
    try {
      const floor = await starsFloor(s, own.gift.regular_gift_id, own.gift.name);
      if (!floor) { upd('next_try_at = ?, note = ?', now + 30 * 60e3, 'No Stars listings of this gift to price against'); return; }
      const min = Number(s.options.gift_resale_star_count_min) || 125;
      const max = Number(s.options.gift_resale_star_count_max) || 100000;
      const price = Math.max(min, Math.min(max, Math.floor(floor.stars * (1 - settings.relistDiscountPct / 100))));
      await s.invoke({ _: 'setGiftResalePrice', received_gift_id: own.rgid, price: { _: 'giftResalePriceStar', star_count: price } });
      upd("status = 'listed', floor_stars = ?, list_stars = ?, listed_at = ?, received_gift_id = ?, force_list = 0, note = NULL",
        floor.stars, price, now, own.rgid);
      this.ownCache = null;
      const perMille = Number(s.options.gift_resale_star_earnings_per_mille) || 800;
      log(this.accountId, 'info', `Listed ${h.gift_name} for ${price} Stars (cheapest Stars listing ${floor.stars}, −${settings.relistDiscountPct}%). `
        + `If it sells you get ${Math.floor((price * perMille) / 1000)} Stars after Telegram's fee; it cost ${h.buy_stars}.`);
    } catch (e) {
      if (floodSeconds(e)) return;
      const tries = h.attempts + 1;
      if (tries >= 5) {
        upd("status = 'failed', attempts = ?, note = ?", tries, e.message);
        log(this.accountId, 'warn', `Could not list ${h.gift_name} for sale: ${e.message}`);
      } else upd('attempts = ?, next_try_at = ?, note = ?', tries, now + 30 * 60e3, e.message);
    }
  }

  /**
   * Record sales of bought gifts from incoming Star transactions. The amount
   * Telegram pays out is already net of its fee; the fee is taken from the
   * transaction too. Reads only transactions newer than the last pass.
   */
  async _trackSales(open) {
    const byName = new Map(open.map((h) => [h.gift_name, h]));
    const key = `sales_seen:${this.accountId}`;
    const seen = Number(getState(key) || 0);
    const stopAt = Math.max(Math.min(...open.map((h) => h.bought_at)) - 3600e3, seen - 10 * 60e3);
    let newest = seen;
    let offset = '';
    for (let page = 0; page < 10 && byName.size; page++) {
      const r = await this._starTransactions('Incoming', offset);
      let reachedOld = false;
      for (const t of r.transactions || []) {
        const at = t.date * 1000;
        newest = Math.max(newest, at);
        if (at < stopAt) { reachedOld = true; break; }
        if (t.is_refund || t.type?._ !== 'starTransactionTypeUpgradedGiftSale') continue;
        const h = byName.get(t.type.gift?.name);
        if (!h || at < h.bought_at - 60e3) continue;
        const net = Number(t.star_amount?.star_count || 0);
        const fee = Number(t.type.commission_star_amount?.star_count || 0);
        const res = db.prepare(`UPDATE holdings SET status = 'sold', sold_at = ?, sold_net_stars = ?, fee_stars = ?, buyer_tg_id = ?, sale_tx_id = ?, note = NULL
          WHERE id = ? AND status IN ('waiting','listed','kept')`).run(at, net, fee, t.type.user_id || null, t.id, h.id);
        if (res.changes) {
          log(this.accountId, 'info', `SOLD ${h.gift_name}: +${net} Stars after Telegram's fee of ${fee}. Bought for ${h.buy_stars}, profit ${net - h.buy_stars} Stars.`);
        }
        byName.delete(h.gift_name);
      }
      if (reachedOld || !r.next_offset) break;
      offset = r.next_offset;
    }
    setState(key, newest);
  }

  _starTransactions(direction, offset = '') {
    const s = this.session;
    const q = (type) => s.invoke({
      _: 'getStarTransactions', owner_id: { _: 'messageSenderUser', user_id: s.me.id },
      subscription_id: '', direction: { _: type }, offset, limit: 50,
    });
    // Newer TDLib names the filter transactionDirection*, older starTransactionDirection*.
    return q(`transactionDirection${direction}`).catch((e) => (floodSeconds(e) ? Promise.reject(e) : q(`starTransactionDirection${direction}`)));
  }

  publicState() {
    const settings = this.settings();
    const acc = this.account() || {};
    const lastRunAt = acc.last_run_at || null;
    return {
      mode: this.cronMode ? 'cron' : 'worker',
      lastRunAt,
      cronStale: this.cronMode && this.running && (!lastRunAt || Date.now() - lastRunAt > 20 * 60e3),
      running: this.running,
      status: this.cronMode ? acc.engine_status || 'stopped' : this.status,
      detail: this.cronMode ? acc.engine_detail || '' : this.statusDetail,
      nextSendAt: this.running ? (this.cronMode ? Number(acc.next_send_at || 0) || null : this.nextSendAt) : null,
      queue: this._candidateCount(settings),
      sentToday: this.sentToday(settings),
      scanCollections: this._scanCollections(settings).length,
      discovery: settings.discovery,
      targetsPending: db.prepare("SELECT COUNT(*) AS n FROM targets WHERE account_id = ? AND status = 'pending'").get(this.accountId).n,
      budget: this.budget(settings),
    };
  }
}

module.exports = { Engine, startOfDay };
