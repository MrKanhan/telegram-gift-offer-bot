'use strict';
/**
 * "Check on Telegram": bulk-checks every not-yet-checked username in an
 * account's target list, several at a time. For each one it finds the user and
 * reads the upgraded gifts on the profile (the same check the engine does, so
 * eligible gifts become offer candidates right away). Usernames that do not
 * exist, and bots, channels, groups and deleted accounts, are deleted.
 *
 * Telegram limits username lookups much more tightly than gift reads. Users
 * whose Telegram id is already known (group imports, catalog owners, earlier
 * checks) skip the lookup, and they keep being checked while lookups wait out
 * a flood limit. Runs in the web process, one job per account.
 */
const { db, log } = require('./db');
const { normalizeSettings } = require('./config');
const { floodSeconds } = require('./telegram');
const { sleep, jitter, checkTarget, saveTargetResult, canaryShowsGifts } = require('./gifts');
const manager = require('./manager');

const BATCH_MS = 60e3;  // cron mode opens the session per batch; keep each batch short
const PAUSE_MS = 250;   // per worker, between two usernames
// Username lookups at the same time. Telegram allows only so many per account
// over time; more in parallel only reaches the limit sooner. The other workers
// read gifts of users whose Telegram id is known.
const MAX_LOOKUPS = 2;

const jobs = new Map(); // accountId -> job

function blankJob() {
  return {
    running: false, stopping: false, status: 'idle', detail: '',
    total: 0, checked: 0, exist: 0, gifts: 0, noGifts: 0, matched: 0,
    notFound: 0, notUser: 0, errors: 0, cleared: 0, giftsHidden: false, workers: 0,
    startedAt: null, finishedAt: null,
  };
}

function state(accountId) {
  const j = jobs.get(Number(accountId));
  if (!j) return blankJob();
  const { q, ...pub } = j; // eslint-disable-line no-unused-vars
  const mins = ((j.finishedAt || Date.now()) - j.startedAt) / 60e3;
  pub.perMin = mins > 0.1 ? Math.round(j.checked / mins) : null;
  return pub;
}

const PENDING_SQL = `SELECT id, username, tg_user_id, name FROM targets
  WHERE account_id = ? AND status = 'pending' ORDER BY id`;

/** Queue the pending usernames not seen yet in this job. Returns how many were added. */
function refill(accountId, q) {
  let added = 0;
  for (const t of db.prepare(PENDING_SQL).all(accountId)) {
    if (q.seen.has(t.id)) continue;
    q.seen.add(t.id);
    (t.tg_user_id ? q.known : q.unknown).push(t);
    added++;
  }
  return added;
}

/** Next username a worker may check now, or null. */
function take(q) {
  const now = Date.now();
  if (now < q.giftsUntil) return null; // the gift read limit blocks every check
  if (q.known.length) return q.known.shift();
  if (now >= q.resolveUntil && q.unknown.length && q.lookups < MAX_LOOKUPS) {
    q.lookups++;
    return { ...q.unknown.shift(), lookup: true };
  }
  return null;
}

/** When the next blocked username can be checked (0: nothing is waiting). */
function nextWake(q) {
  if (!q.known.length && !q.unknown.length) return 0;
  if (q.known.length) return q.giftsUntil;
  return Math.max(q.giftsUntil, q.resolveUntil);
}

function record(accountId, job, t, r) {
  job.checked++;
  if (r.result === 'not_found' || r.result === 'not_user') {
    if (r.result === 'not_found') job.notFound++; else job.notUser++;
    db.prepare('DELETE FROM targets WHERE id = ?').run(t.id);
    return;
  }
  if (r.result === 'exist') { // gifts hidden from this login: keep it pending, with its id
    job.exist++;
    db.prepare("UPDATE targets SET tg_user_id = ?, name = ? WHERE id = ? AND status = 'pending'").run(r.userId, r.name, t.id);
    return;
  }
  if (r.result === 'error') job.errors++;
  else {
    job.exist++;
    if (r.result === 'gifts') job.gifts++; else job.noGifts++;
    job.matched += r.eligible || 0;
    for (const g of r.found || []) log(accountId, 'info', `Found target ${g.name} worth $${(g.cents / 100).toFixed(2)} on @${t.username}'s profile`);
  }
  saveTargetResult(t.id, r);
}

/** Check the canary once per job: while it shows no gifts, only check that users exist. */
async function canary(accountId, job, s, settings) {
  if (job.canaryDone || !settings.canaryUsername) { job.canaryDone = true; return; }
  const c = await canaryShowsGifts(s, settings.canaryUsername); // flood limits throw
  job.canaryDone = true;
  if (!c.ok) {
    job.giftsHidden = true;
    log(accountId, 'warn', c.error
      ? `Username check: canary @${settings.canaryUsername} could not be checked (${c.error}); checking only that usernames exist`
      : `Username check: Telegram shows this login no gifts on canary @${settings.canaryUsername}; checking only that usernames exist`);
  }
}

async function worker(accountId, job, s, settings, until) {
  const { q } = job;
  while (!job.stopping && Date.now() < until) {
    const { lookup, ...t } = take(q) || {};
    if (!t.id) return;
    try {
      // The engine may have checked it meanwhile, or it was removed.
      if (db.prepare('SELECT status FROM targets WHERE id = ?').get(t.id)?.status !== 'pending') { job.total--; continue; }
      job.detail = `Checking @${t.username}`;
      record(accountId, job, t, await checkTarget(s, t, settings, { gifts: !job.giftsHidden }));
    } catch (e) {
      const secs = floodSeconds(e);
      if (!secs) { record(accountId, job, t, { result: 'error', error: e.message }); continue; }
      // Put it back and block that kind of check until the limit is over.
      const resume = Date.now() + (secs + 2) * 1000;
      if (e.stage === 'resolve') { q.unknown.unshift(t); q.resolveUntil = Math.max(q.resolveUntil, resume); }
      else { (t.tg_user_id ? q.known : q.unknown).unshift(t); q.giftsUntil = Math.max(q.giftsUntil, resume); }
      continue;
    } finally {
      if (lookup) q.lookups--;
    }
    await sleep(jitter(PAUSE_MS));
  }
}

async function runJob(accountId, job) {
  const { q } = job;
  while (!job.stopping) {
    if (!q.known.length && !q.unknown.length) {
      const added = refill(accountId, q); // usernames imported while the check ran
      job.total += added;
      if (!added) break;
    }
    const wake = nextWake(q);
    if (wake > Date.now()) {
      job.status = 'flood_wait';
      job.detail = `Telegram limits ${q.known.length && Date.now() < q.giftsUntil ? 'gift reads' : 'username lookups'}. Continuing at ${new Date(wake).toLocaleTimeString()}.`;
      while (!job.stopping && Date.now() < wake) await sleep(Math.min(5000, wake - Date.now()));
      continue;
    }
    job.status = 'checking';
    try {
      await manager.withSession(accountId, async (s) => {
        const settings = normalizeSettings(JSON.parse(db.prepare('SELECT settings FROM accounts WHERE id = ?').get(accountId)?.settings || '{}'));
        try {
          await canary(accountId, job, s, settings);
        } catch (e) {
          if (!floodSeconds(e)) throw e;
          q.resolveUntil = Math.max(q.resolveUntil, Date.now() + (floodSeconds(e) + 2) * 1000);
          q.giftsUntil = q.resolveUntil; // gifts are not read until the canary says they are visible
          return;
        }
        const until = Date.now() + BATCH_MS;
        job.workers = settings.checkWorkers;
        await Promise.all(Array.from({ length: settings.checkWorkers }, () => worker(accountId, job, s, settings, until)));
        job.workers = 0;
      }, { waitMs: 120e3 });
    } catch (e) {
      job.status = 'error';
      job.detail = e.message;
      log(accountId, 'error', `Username check stopped: ${e.message}`);
      break;
    }
  }
}

/** Start checking. Also deletes usernames the engine already found to be invalid. */
function start(accountId, byUser) {
  const id = Number(accountId);
  if (jobs.get(id)?.running) return state(id);
  const cleared = db.prepare("DELETE FROM targets WHERE account_id = ? AND status IN ('not_found', 'not_user')").run(id).changes;
  // A flood limit already in force (from the engine or an earlier check) holds back username lookups.
  const floodUntil = Math.max(manager.get(id).session.floodUntil || 0, Number(db.prepare('SELECT flood_until FROM accounts WHERE id = ?').get(id)?.flood_until || 0));
  const q = { known: [], unknown: [], seen: new Set(), resolveUntil: floodUntil, giftsUntil: 0, lookups: 0 };
  const total = refill(id, q);
  const job = { ...blankJob(), running: true, status: 'checking', total, cleared, startedAt: Date.now(), q };
  jobs.set(id, job);
  log(id, 'info', `${byUser} started checking ${total} username(s) and their gifts on Telegram (${q.known.length} with a known Telegram id)${cleared ? `; removed ${cleared} already known to be invalid` : ''}`);
  runJob(id, job)
    .catch((e) => { job.status = 'error'; job.detail = e.message; log(id, 'error', `Username check failed: ${e.message}`); })
    .finally(() => {
      job.running = false;
      job.workers = 0;
      job.finishedAt = Date.now();
      if (job.status !== 'error') { job.status = job.stopping ? 'stopped' : 'done'; job.detail = ''; }
      log(id, 'info', `Username check ${job.status}: ${job.checked} checked, ${job.gifts} with upgraded gifts (${job.matched} matching the filters), ${job.noGifts} without, ${job.notFound + job.notUser} deleted (${job.notFound} not found, ${job.notUser} not a person), ${job.errors} errors`);
    });
  return state(id);
}

function stop(accountId) {
  const job = jobs.get(Number(accountId));
  if (job?.running) { job.stopping = true; job.detail = 'Stopping after the usernames being checked now…'; }
  return state(accountId);
}

function stopAll() { for (const j of jobs.values()) j.stopping = true; }

module.exports = { start, stop, state, stopAll };
