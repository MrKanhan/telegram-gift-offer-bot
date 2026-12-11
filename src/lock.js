'use strict';
// Cross-process locks stored in SQLite. TDLib can open an account's session
// folder from one process at a time, so in cron mode the web app and the cron
// job take turns. The web app can ask the current holder to yield early.
const { db } = require('./db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tryAcquire = db.transaction((name, holder, ttlMs) => {
  const now = Date.now();
  const row = db.prepare('SELECT * FROM locks WHERE name = ?').get(name);
  if (row && row.holder !== holder && row.expires_at > now) return false;
  db.prepare('INSERT OR REPLACE INTO locks (name, holder, expires_at, wanted_at) VALUES (?, ?, ?, NULL)')
    .run(name, holder, now + ttlMs);
  return true;
});

function acquire(name, holder, ttlMs) {
  try { return tryAcquire(name, holder, ttlMs); } catch { return false; }
}

/** Wait up to waitMs for the lock, asking the current holder to yield. */
async function acquireWait(name, holder, ttlMs, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) {
    if (acquire(name, holder, ttlMs)) return true;
    if (Date.now() >= until) return false;
    want(name);
    await sleep(700);
  }
}

function refresh(name, holder, ttlMs) {
  db.prepare('UPDATE locks SET expires_at = ? WHERE name = ? AND holder = ?').run(Date.now() + ttlMs, name, holder);
}

function release(name, holder) {
  db.prepare('DELETE FROM locks WHERE name = ? AND holder = ?').run(name, holder);
}

/** Ask the holder to finish early. */
function want(name) {
  db.prepare('UPDATE locks SET wanted_at = ? WHERE name = ?').run(Date.now(), name);
}

function isWanted(name, holder) {
  const row = db.prepare('SELECT wanted_at FROM locks WHERE name = ? AND holder = ?').get(name, holder);
  return !!row?.wanted_at;
}

function holderOf(name) {
  const row = db.prepare('SELECT holder, expires_at FROM locks WHERE name = ?').get(name);
  return row && row.expires_at > Date.now() ? row.holder : null;
}

const accountLock = (id) => `account:${id}`;

module.exports = { acquire, acquireWait, refresh, release, want, isWanted, holderOf, accountLock };
