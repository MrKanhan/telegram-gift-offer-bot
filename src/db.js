'use strict';
require('./env');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

// Keep live databases and Telegram sessions out of synced folders (OneDrive):
// on Windows they go to %LOCALAPPDATA%\gift-offer-desk unless DATA_DIR is set.
const DATA_DIR = process.env.DATA_DIR
  || (process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'gift-offer-desk')
    : path.join(__dirname, '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 8000'); // web app and cron job may write at the same time

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'viewer',
  permissions   TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | active | disabled
  created_at    INTEGER NOT NULL,
  last_login    INTEGER
);

CREATE TABLE IF NOT EXISTS accounts (
  id             INTEGER PRIMARY KEY,
  owner_user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label          TEXT NOT NULL,
  api_id         INTEGER NOT NULL,
  api_hash       TEXT NOT NULL,
  phone          TEXT NOT NULL,
  tg_user_id     INTEGER,
  tg_name        TEXT,
  auth_state     TEXT NOT NULL DEFAULT 'new',       -- new | authorized | logged_out
  settings       TEXT NOT NULL DEFAULT '{}',
  star_balance   INTEGER,
  escrow_mode    TEXT NOT NULL DEFAULT 'unknown',   -- unknown | telegram | none
  engine_enabled INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_members (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_control INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, user_id)
);

CREATE TABLE IF NOT EXISTS collections (
  id              INTEGER PRIMARY KEY,
  prefix          TEXT NOT NULL UNIQUE,
  title           TEXT,
  regular_gift_id TEXT,
  total_upgraded  INTEGER,
  max_upgraded    INTEGER,
  floor_stars     INTEGER,
  floor_usd_cents INTEGER,
  listed_count    INTEGER,
  enabled         INTEGER NOT NULL DEFAULT 1,
  valid           INTEGER NOT NULL DEFAULT 1,
  scanned_count   INTEGER NOT NULL DEFAULT 0,
  eligible_count  INTEGER NOT NULL DEFAULT 0,
  last_synced     INTEGER,
  note            TEXT
);

CREATE TABLE IF NOT EXISTS gifts (
  name            TEXT PRIMARY KEY,
  prefix          TEXT NOT NULL,
  title           TEXT,
  number          INTEGER,
  owner_tg_id     INTEGER,
  owner_name      TEXT,
  value_usd_cents INTEGER,
  eligible        INTEGER NOT NULL DEFAULT 0,
  skip_reason     TEXT,
  checked_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gifts_eligible ON gifts(eligible, value_usd_cents);

CREATE TABLE IF NOT EXISTS offers (
  id                 INTEGER PRIMARY KEY,
  account_id         INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gift_name          TEXT NOT NULL,
  gift_title         TEXT,
  gift_number        INTEGER,
  owner_tg_id        INTEGER NOT NULL,
  owner_name         TEXT,
  price_stars        INTEGER NOT NULL,
  star_usd_rate      REAL NOT NULL,
  value_cents_offer  INTEGER,
  value_cents_accept INTEGER,
  status             TEXT NOT NULL,   -- dry_run | sending | pending | accepted | rejected | expired | failed
  error              TEXT,
  chat_id            INTEGER,
  message_id         INTEGER,
  dry_run            INTEGER NOT NULL DEFAULT 0,
  sent_at            INTEGER NOT NULL,
  expires_at         INTEGER,
  resolved_at        INTEGER
);
CREATE INDEX IF NOT EXISTS offers_acc_status ON offers(account_id, status);
CREATE INDEX IF NOT EXISTS offers_acc_owner ON offers(account_id, owner_tg_id);
CREATE INDEX IF NOT EXISTS offers_acc_gift ON offers(account_id, gift_name);
CREATE INDEX IF NOT EXISTS offers_msg ON offers(chat_id, message_id);

CREATE TABLE IF NOT EXISTS blocked_gifts (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gift_name  TEXT NOT NULL,
  reason     TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, gift_name)
);

CREATE TABLE IF NOT EXISTS logs (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER,
  level      TEXT NOT NULL,
  msg        TEXT NOT NULL,
  ts         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS logs_acc ON logs(account_id, id);
`);

// Cross-process state (cron mode) and locks.
db.exec(`
CREATE TABLE IF NOT EXISTS locks (
  name       TEXT PRIMARY KEY,
  holder     TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  wanted_at  INTEGER
);
CREATE TABLE IF NOT EXISTS app_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`);

// Username targets: Telegram usernames imported by the user. The engine checks
// each one once (its profile's upgraded gifts) and remembers the result.
// Gifts bought through accepted offers, and their resale.
db.exec(`
CREATE TABLE IF NOT EXISTS targets (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  username    TEXT NOT NULL COLLATE NOCASE,
  status      TEXT NOT NULL DEFAULT 'pending',  -- pending | gifts | no_gifts | not_found | not_user | error
  tg_user_id  INTEGER,
  name        TEXT,
  upgraded    INTEGER,                          -- upgraded gifts visible on the profile
  eligible    INTEGER,                          -- of those, how many pass the offer filters
  error       TEXT,
  created_at  INTEGER NOT NULL,
  checked_at  INTEGER,
  UNIQUE (account_id, username)
);
CREATE INDEX IF NOT EXISTS targets_acc_status ON targets(account_id, status, id);

CREATE TABLE IF NOT EXISTS holdings (
  id               INTEGER PRIMARY KEY,
  account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gift_name        TEXT NOT NULL,
  gift_title       TEXT,
  received_gift_id TEXT,
  offer_id         INTEGER,
  seller_tg_id     INTEGER,
  buy_stars        INTEGER NOT NULL,
  star_usd_rate    REAL NOT NULL,
  bought_at        INTEGER NOT NULL,
  status           TEXT NOT NULL,   -- waiting | listed | sold | kept | gone | failed
  force_list       INTEGER NOT NULL DEFAULT 0,
  floor_stars      INTEGER,
  list_stars       INTEGER,
  listed_at        INTEGER,
  next_try_at      INTEGER,
  attempts         INTEGER NOT NULL DEFAULT 0,
  sold_at          INTEGER,
  sold_net_stars   INTEGER,         -- Stars received after Telegram's fee
  fee_stars        INTEGER,         -- Telegram's commission on the sale
  buyer_tg_id      INTEGER,
  sale_tx_id       TEXT,
  note             TEXT
);
CREATE INDEX IF NOT EXISTS holdings_acc_status ON holdings(account_id, status);
`);

// Additive migrations for databases created by earlier versions.
const accountCols = new Set(db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name));
for (const [col, type] of [
  ['engine_status', 'TEXT'], ['engine_detail', 'TEXT'], ['next_send_at', 'INTEGER'],
  ['last_run_at', 'INTEGER'], ['flood_until', 'INTEGER'],
  ['auth_prompt', 'TEXT'], ['auth_answer', 'TEXT'], ['auth_error', 'TEXT'],
]) {
  if (!accountCols.has(col)) db.exec(`ALTER TABLE accounts ADD COLUMN ${col} ${type}`);
}
// gifts.via = 'profile' when the gift was found on its owner's profile (username targets).
if (!new Set(db.prepare('PRAGMA table_info(gifts)').all().map((c) => c.name)).has('via')) {
  db.exec('ALTER TABLE gifts ADD COLUMN via TEXT');
}

// targets.source = where a username came from: "import" or "@groupname".
if (!new Set(db.prepare('PRAGMA table_info(targets)').all().map((c) => c.name)).has('source')) {
  db.exec('ALTER TABLE targets ADD COLUMN source TEXT');
}

const getState = (key) => db.prepare('SELECT value FROM app_state WHERE key = ?').get(key)?.value ?? null;
const setState = (key, value) => db.prepare('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)').run(key, value == null ? null : String(value));

function log(accountId, level, msg) {
  db.prepare('INSERT INTO logs (account_id, level, msg, ts) VALUES (?, ?, ?, ?)')
    .run(accountId ?? null, level, String(msg).slice(0, 2000), Date.now());
  const tag = accountId ? `[acc ${accountId}]` : '[app]';
  (level === 'error' ? console.error : console.log)(`${new Date().toISOString()} ${tag} ${level}: ${msg}`);
}

// Keep the log table from growing forever.
setInterval(() => {
  db.prepare('DELETE FROM logs WHERE ts < ?').run(Date.now() - 14 * 86400e3);
}, 6 * 3600e3).unref();

module.exports = { db, log, DATA_DIR, getState, setState };
