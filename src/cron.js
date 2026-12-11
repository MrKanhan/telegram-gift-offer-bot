#!/usr/bin/env node
'use strict';
/**
 * Background worker for CRON mode (cPanel / shared hosting).
 * Run every 5 minutes, e.g.:
 *   *\/5 * * * * cd /home/USER/gift-offer-desk && /path/to/node src/cron.js >> cron.log 2>&1
 *
 * Each run: for every authorized Telegram account, open the TDLib session,
 * track pending offers, sync collections if needed, scan gifts and send any
 * offers that are due, then close the session and exit. The run is bounded by
 * CRON_MAX_SECONDS and ends early if the dashboard needs the session.
 */
require('./env');
const { db, log } = require('./db');
const { TgSession } = require('./telegram');
const { Engine } = require('./engine');
const lock = require('./lock');

const MAX_SECONDS = Math.max(30, Number(process.env.CRON_MAX_SECONDS || 240));
const HOLDER = `cron:${process.pid}`;
const started = Date.now();
const deadline = started + MAX_SECONDS * 1000;

async function runAccount(acc, accDeadline) {
  const name = lock.accountLock(acc.id);
  const ttl = accDeadline - Date.now() + 60e3;
  if (!lock.acquire(name, HOLDER, ttl)) {
    console.log(`[acc ${acc.id}] skipped: in use by ${lock.holderOf(name)}`);
    return;
  }
  const session = new TgSession(acc.id);
  session.nonInteractive = true;
  const engine = new Engine(acc.id, session, { cronMode: true });
  const shouldYield = () => {
    lock.refresh(name, HOLDER, ttl);
    if (lock.isWanted(name, HOLDER)) { console.log(`[acc ${acc.id}] yielding to the dashboard`); return true; }
    return false;
  };
  try {
    // Heartbeat first, so the dashboard knows cron is alive even if Telegram fails.
    db.prepare('UPDATE accounts SET last_run_at = ? WHERE id = ?').run(Date.now(), acc.id);
    await session.start();
    if (!session.ready) {
      const err = session.lastError || 'Telegram is not connected';
      engine._set('waiting_telegram', err);
      if (/needs a new login|AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED/i.test(err)) {
        // Stop retrying every run until someone reconnects from the dashboard.
        db.prepare("UPDATE accounts SET auth_state = 'logged_out' WHERE id = ?").run(acc.id);
        log(acc.id, 'warn', 'Telegram session is no longer valid. Reconnect it under Telegram accounts.');
      }
      return;
    }
    await engine.runOnce({ deadline: accDeadline, shouldYield });
  } catch (e) {
    log(acc.id, 'error', `Cron run failed: ${e.message}`);
  } finally {
    engine.dispose();
    await session.stop().catch(() => {});
    lock.release(name, HOLDER);
  }
}

async function main() {
  // Only one cron run at a time (a slow run must not overlap the next one).
  if (!lock.acquire('cron', HOLDER, (MAX_SECONDS + 120) * 1000)) {
    console.log(`${new Date().toISOString()} previous cron run still active, skipping`);
    return;
  }
  try {
    const accounts = db.prepare("SELECT * FROM accounts WHERE auth_state = 'authorized' ORDER BY id").all();
    // Accounts with the engine on get the time; others only get status tracking.
    for (let i = 0; i < accounts.length; i++) {
      const left = deadline - Date.now();
      if (left < 20e3) break;
      const share = Math.floor(left / (accounts.length - i));
      await runAccount(accounts[i], Date.now() + share);
    }
    console.log(`${new Date().toISOString()} cron run finished in ${Math.round((Date.now() - started) / 1000)}s (${accounts.length} account(s))`);
  } finally {
    lock.release('cron', HOLDER);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => setTimeout(() => process.exit(), 500));
