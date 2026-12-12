'use strict';
/**
 * "Check on Telegram": looks up every not-yet-checked username in an
 * account's target list and deletes the ones that do not exist on Telegram,
 * or that are not a person (bots, channels, groups, deleted accounts).
 *
 * Usernames that exist stay pending, with their Telegram user id saved, so the
 * engine can read their gifts later without looking the username up again.
 * Runs in the web process, one job per account, paced like the engine and
 * waiting out Telegram flood limits.
 */
const { db, log } = require('./db');
const { normalizeSettings } = require('./config');
const { floodSeconds } = require('./telegram');
const { sleep } = require('./gifts');
const manager = require('./manager');

const BATCH_MS = 60e3; // cron mode opens the session per batch; keep each batch short

const jobs = new Map(); // accountId -> job

function blankJob() {
  return {
    running: false, stopping: false, status: 'idle', detail: '',
    total: 0, checked: 0, exist: 0, notFound: 0, notUser: 0, errors: 0, cleared: 0,
    startedAt: null, finishedAt: null,
  };
}

function state(accountId) {
  const j = jobs.get(Number(accountId));
  if (!j) return blankJob();
  const { cursor, ...pub } = j; // eslint-disable-line no-unused-vars
  return pub;
}

/** Look up one username. Returns 'exist' | 'not_found' | 'not_user' | 'error'; throws on flood limits. */
async function lookup(session, t) {
  let chat;
  try {
    chat = await session.invoke({ _: 'searchPublicChat', username: t.username });
  } catch (e) {
    if (floodSeconds(e)) throw e;
    if (/NOT_OCCUPIED|INVALID|not found/i.test(e.message || '')) return { result: 'not_found' };
    return { result: 'error', error: e.message };
  }
  if (chat.type?._ !== 'chatTypePrivate') return { result: 'not_user' };
  const userId = chat.type.user_id;
  if (userId === session.me?.id) return { result: 'not_user' };
  const user = await session.invoke({ _: 'getUser', user_id: userId }).catch((e) => { if (floodSeconds(e)) throw e; return null; });
  if (!user || user.type?._ !== 'userTypeRegular') return { result: 'not_user' };
  return { result: 'exist', userId, name: chat.title };
}

function nextTarget(accountId, cursor) {
  return db.prepare(`SELECT id, username FROM targets WHERE account_id = ? AND status = 'pending'
    AND tg_user_id IS NULL AND id > ? ORDER BY id LIMIT 1`).get(accountId, cursor);
}

async function runJob(accountId, job) {
  const acc = () => db.prepare('SELECT settings FROM accounts WHERE id = ?').get(accountId);
  const del = db.prepare('DELETE FROM targets WHERE id = ?');
  const keep = db.prepare("UPDATE targets SET tg_user_id = ?, name = ? WHERE id = ? AND status = 'pending'");
  const fail = db.prepare("UPDATE targets SET status = 'error', error = ?, checked_at = ? WHERE id = ? AND status = 'pending'");

  while (!job.stopping) {
    if (!nextTarget(accountId, job.cursor)) break;
    const { session } = manager.get(accountId);
    const floodUntil = Math.max(session.floodUntil, Number(db.prepare('SELECT flood_until FROM accounts WHERE id = ?').get(accountId)?.flood_until || 0));
    if (floodUntil > Date.now()) {
      job.status = 'flood_wait';
      job.detail = `Telegram limits username lookups. Continuing at ${new Date(floodUntil).toLocaleTimeString()}.`;
      while (!job.stopping && Date.now() < floodUntil) await sleep(Math.min(5000, floodUntil - Date.now()));
      continue;
    }
    job.status = 'checking';
    try {
      await manager.withSession(accountId, async (s) => {
        const until = Date.now() + BATCH_MS;
        while (!job.stopping && Date.now() < until) {
          const t = nextTarget(accountId, job.cursor);
          if (!t) return;
          job.detail = `Checking @${t.username}`;
          const r = await lookup(s, t); // a flood limit throws and ends the batch; the target stays queued
          job.cursor = t.id;
          job.checked++;
          if (r.result === 'exist') { job.exist++; keep.run(r.userId, r.name, t.id); }
          else if (r.result === 'not_found') { job.notFound++; del.run(t.id); }
          else if (r.result === 'not_user') { job.notUser++; del.run(t.id); }
          else { job.errors++; fail.run(r.error, Date.now(), t.id); }
          const delay = normalizeSettings(JSON.parse(acc()?.settings || '{}')).scanDelaySec;
          await sleep(Math.round(delay * 1000 * (0.7 + Math.random() * 0.6)));
        }
      }, { waitMs: 120e3 });
    } catch (e) {
      if (!floodSeconds(e)) {
        job.status = 'error';
        job.detail = e.message;
        log(accountId, 'error', `Username check stopped: ${e.message}`);
        break;
      }
    }
  }
}

/** Start checking. Also deletes usernames the engine already found to be invalid. */
function start(accountId, byUser) {
  const id = Number(accountId);
  if (jobs.get(id)?.running) return state(id);
  const cleared = db.prepare("DELETE FROM targets WHERE account_id = ? AND status IN ('not_found', 'not_user')").run(id).changes;
  const total = db.prepare("SELECT COUNT(*) AS n FROM targets WHERE account_id = ? AND status = 'pending' AND tg_user_id IS NULL").get(id).n;
  const job = { ...blankJob(), running: true, status: 'checking', total, cleared, startedAt: Date.now(), cursor: 0 };
  jobs.set(id, job);
  log(id, 'info', `${byUser} started checking ${total} username(s) on Telegram${cleared ? `; removed ${cleared} already known to be invalid` : ''}`);
  runJob(id, job)
    .catch((e) => { job.status = 'error'; job.detail = e.message; log(id, 'error', `Username check failed: ${e.message}`); })
    .finally(() => {
      job.running = false;
      job.finishedAt = Date.now();
      if (job.status !== 'error') { job.status = job.stopping ? 'stopped' : 'done'; job.detail = ''; }
      log(id, 'info', `Username check ${job.status}: ${job.checked} checked, ${job.exist} exist, ${job.notFound + job.notUser} deleted (${job.notFound} not found, ${job.notUser} not a person), ${job.errors} errors`);
    });
  return state(id);
}

function stop(accountId) {
  const job = jobs.get(Number(accountId));
  if (job?.running) { job.stopping = true; job.detail = 'Stopping after the current username…'; }
  return state(accountId);
}

function stopAll() { for (const j of jobs.values()) j.stopping = true; }

module.exports = { start, stop, state, stopAll };
