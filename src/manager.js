'use strict';
const { db, log } = require('./db');
const { TgSession } = require('./telegram');
const { Engine } = require('./engine');

/** One TgSession + Engine per Telegram account, created lazily. */
const sessions = new Map();
const engines = new Map();

function get(accountId) {
  const id = Number(accountId);
  if (!sessions.has(id)) {
    const s = new TgSession(id);
    sessions.set(id, s);
    engines.set(id, new Engine(id, s));
  }
  return { session: sessions.get(id), engine: engines.get(id) };
}

async function remove(accountId) {
  const id = Number(accountId);
  const { session, engine } = get(id);
  engine.dispose();
  await session.logout().catch(() => {});
  sessions.delete(id);
  engines.delete(id);
}

/** On boot: reconnect authorized accounts and resume engines that were running. */
async function boot() {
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
}

module.exports = { get, remove, boot, shutdown };
