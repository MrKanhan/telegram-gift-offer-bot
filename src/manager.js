'use strict';
const { db, log } = require('./db');
const { RUN_MODE } = require('./env');
const { TgSession } = require('./telegram');
const { Engine } = require('./engine');
const lock = require('./lock');

const CRON = RUN_MODE === 'cron';
const HOLDER = `web:${process.pid}`;

/** One TgSession + Engine per Telegram account, created lazily. */
const sessions = new Map();
const engines = new Map();
const chains = new Map(); // per-account in-process serialisation (cron mode)

function get(accountId) {
  const id = Number(accountId);
  if (!sessions.has(id)) {
    const s = new TgSession(id);
    sessions.set(id, s);
    engines.set(id, new Engine(id, s, { cronMode: CRON }));
  }
  return { session: sessions.get(id), engine: engines.get(id) };
}

function serialize(id, fn) {
  const prev = chains.get(id) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(id, next.catch(() => {}));
  return next;
}

const busyError = () => Object.assign(new Error('The background cron job is using this Telegram account right now. Try again in a minute.'), { status: 409 });

/**
 * Run fn(session) with a connected Telegram session.
 * worker mode: the session is always open.
 * cron mode:   open it on demand (taking turns with the cron job), then close it.
 */
async function withSession(accountId, fn, { waitMs = 45e3 } = {}) {
  const id = Number(accountId);
  const { session } = get(id);
  if (!CRON) {
    if (!session.ready) throw Object.assign(new Error('That Telegram account is not connected'), { status: 400 });
    return fn(session);
  }
  return serialize(id, async () => {
    const name = lock.accountLock(id);
    if (!await lock.acquireWait(name, HOLDER, 120e3, waitMs)) throw busyError();
    try {
      session.nonInteractive = true;
      if (session.state === 'error') session.state = 'stopped';
      await session.start();
      if (!session.ready) throw Object.assign(new Error(session.lastError || 'Could not connect to Telegram'), { status: 400 });
      return await fn(session);
    } finally {
      await session.stop().catch(() => {});
      lock.release(name, HOLDER);
    }
  });
}

/** Start the interactive login (code / password are answered from the dashboard). */
function connect(accountId) {
  const id = Number(accountId);
  const { session } = get(id);
  if (session.state === 'error') session.state = 'stopped';
  db.prepare('UPDATE accounts SET auth_error = NULL WHERE id = ?').run(id);
  if (!CRON) {
    session.start().catch((e) => log(id, 'error', `Connect failed: ${e.message}`));
    return;
  }
  serialize(id, async () => {
    const name = lock.accountLock(id);
    if (!await lock.acquireWait(name, HOLDER, 15 * 60e3, 60e3)) {
      db.prepare('UPDATE accounts SET auth_error = ? WHERE id = ?').run(busyError().message, id);
      return;
    }
    try {
      session.nonInteractive = false;
      await session.start();
    } finally {
      await session.stop().catch(() => {});
      lock.release(name, HOLDER);
    }
  }).catch((e) => log(id, 'error', `Connect failed: ${e.message}`));
}

async function disconnect(accountId) {
  const { session, engine } = get(accountId);
  engine.stop();
  if (!CRON) await session.stop();
}

async function logout(accountId) {
  const id = Number(accountId);
  const { session, engine } = get(id);
  engine.stop();
  if (!CRON) return session.logout();
  return serialize(id, async () => {
    const name = lock.accountLock(id);
    if (!await lock.acquireWait(name, HOLDER, 120e3, 60e3)) throw busyError();
    try {
      session.nonInteractive = true;
      await session.start().catch(() => {});
      await session.logout();
    } finally {
      lock.release(name, HOLDER);
    }
  });
}

async function remove(accountId) {
  const id = Number(accountId);
  const { engine } = get(id);
  engine.dispose();
  await logout(id).catch(() => {});
  sessions.delete(id);
  engines.delete(id);
}

/** Telegram status for the dashboard. */
function telegramState(acc) {
  const { session } = get(acc.id);
  const st = session.publicState(CRON);
  if (CRON) {
    const holder = lock.holderOf(lock.accountLock(acc.id));
    // A prompt left behind by a process that has gone away is stale.
    if (st.prompt && !holder) { st.prompt = null; st.state = acc.auth_state === 'authorized' ? 'ready' : 'stopped'; }
    if (!st.prompt && acc.auth_state !== 'authorized' && holder?.startsWith('web:')) st.state = 'starting';
  }
  return st;
}

/** worker mode: reconnect authorized accounts and resume engines that were running. */
async function boot() {
  if (CRON) {
    log(null, 'info', 'Running in CRON mode: background work is done by `node src/cron.js` (run it from a cron job every 5 minutes)');
    return;
  }
  const accounts = db.prepare("SELECT * FROM accounts WHERE auth_state = 'authorized'").all();
  for (const a of accounts) {
    const { session, engine } = get(a.id);
    session.start().catch((e) => log(a.id, 'error', `Reconnect failed: ${e.message}`));
    if (a.engine_enabled) engine.start();
  }
}

async function shutdown() {
  for (const e of engines.values()) e.dispose();
  await Promise.all([...sessions.values()].map((s) => s.stop()));
  db.prepare('DELETE FROM locks WHERE holder = ?').run(HOLDER);
}

module.exports = { CRON, get, withSession, connect, disconnect, logout, remove, telegramState, boot, shutdown };
