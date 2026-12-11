'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { db, log, DATA_DIR } = require('./db');
const { PERMISSIONS, ROLE_PRESETS, DEFAULT_SETTINGS, ALLOWED_DURATIONS_H, normalizeSettings } = require('./config');
const manager = require('./manager');
const { evaluateGift, saveGift, syncCollections, syncOneCollection } = require('./gifts');
const { startOfDay } = require('./engine');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

// ---------------------------------------------------------------- sessions
function sessionSecret() {
  const file = path.join(DATA_DIR, 'session.secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

db.exec('CREATE TABLE IF NOT EXISTS web_sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL)');
class SqliteStore extends session.Store {
  get(sid, cb) {
    const row = db.prepare('SELECT data, expires FROM web_sessions WHERE sid = ?').get(sid);
    if (!row || row.expires < Date.now()) return cb(null, null);
    cb(null, JSON.parse(row.data));
  }
  set(sid, sess, cb) {
    const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400e3;
    db.prepare('INSERT OR REPLACE INTO web_sessions (sid, data, expires) VALUES (?, ?, ?)').run(sid, JSON.stringify(sess), expires);
    cb?.(null);
  }
  destroy(sid, cb) { db.prepare('DELETE FROM web_sessions WHERE sid = ?').run(sid); cb?.(null); }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}
setInterval(() => db.prepare('DELETE FROM web_sessions WHERE expires < ?').run(Date.now()), 3600e3).unref();

const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
  });
  next();
});
app.use(express.json({ limit: '100kb' }));
app.use(session({
  store: new SqliteStore(),
  secret: sessionSecret(),
  name: 'gob.sid',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'strict', secure: !!process.env.COOKIE_SECURE, maxAge: 7 * 86400e3 },
}));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

// Mutating API calls must be JSON (blocks cross-site form posts).
app.use('/api', (req, res, next) => {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Send JSON' });
  }
  next();
});

// ------------------------------------------------------------------- users
function userPerms(u) {
  if (u.role === 'admin') return Object.keys(PERMISSIONS);
  try { return JSON.parse(u.permissions); } catch { return []; }
}
function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, status: u.status, permissions: userPerms(u), created_at: u.created_at, last_login: u.last_login };
}
function currentUser(req) {
  if (!req.session.userId) return null;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  return u && u.status === 'active' ? u : null;
}
const can = (u, perm) => userPerms(u).includes(perm);

function requireAuth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: 'Please log in' });
  req.user = u;
  next();
}
const requirePerm = (perm) => (req, res, next) => (can(req.user, perm) ? next() : res.status(403).json({ error: `Missing permission: ${perm}` }));

// Wrap async routes so errors become JSON responses.
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  res.status(e.status || 500).json({ error: e.message || 'Server error' });
});
const fail = (status, message) => Object.assign(new Error(message), { status });

const authLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts, try again later' } });

app.post('/api/auth/signup', authLimiter, h(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw fail(400, 'Username: 3-32 letters, digits, _ . -');
  if (password.length < 8) throw fail(400, 'Password must be at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw fail(409, 'Username is taken');
  const first = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  const role = first ? 'admin' : 'operator';
  db.prepare('INSERT INTO users (username, password_hash, role, permissions, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(username, await bcrypt.hash(password, 12), role, JSON.stringify(ROLE_PRESETS[role]), first ? 'active' : 'pending', Date.now());
  log(null, 'info', `New signup: ${username}${first ? ' (first user, made admin)' : ' (waiting for approval)'}`);
  res.json({ ok: true, pending: !first, message: first ? 'Admin account created. You can log in now.' : 'Account created. An admin must approve it before you can log in.' });
}));

app.post('/api/auth/login', authLimiter, h(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(req.body.username || '').trim());
  const ok = u && await bcrypt.compare(String(req.body.password || ''), u.password_hash);
  if (!ok) throw fail(401, 'Wrong username or password');
  if (u.status === 'pending') throw fail(403, 'Your account is waiting for admin approval');
  if (u.status !== 'active') throw fail(403, 'Your account is disabled');
  await new Promise((r, j) => req.session.regenerate((e) => (e ? j(e) : r())));
  req.session.userId = u.id;
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(Date.now(), u.id);
  res.json({ user: publicUser(u) });
}));

app.post('/api/auth/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user), permissions: PERMISSIONS, roles: ROLE_PRESETS });
});

app.post('/api/auth/password', requireAuth, h(async (req, res) => {
  if (!await bcrypt.compare(String(req.body.current || ''), req.user.password_hash)) throw fail(400, 'Current password is wrong');
  const next = String(req.body.next || '');
  if (next.length < 8) throw fail(400, 'New password must be at least 8 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(next, 12), req.user.id);
  res.json({ ok: true });
}));

// ------------------------------------------------------------- user admin
app.get('/api/users', requireAuth, requirePerm('users.manage'), (req, res) => {
  res.json({ users: db.prepare('SELECT * FROM users ORDER BY id').all().map(publicUser) });
});

app.patch('/api/users/:id', requireAuth, requirePerm('users.manage'), h(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw fail(404, 'User not found');
  const role = req.body.role ?? u.role;
  const status = req.body.status ?? u.status;
  if (!ROLE_PRESETS[role]) throw fail(400, 'Unknown role');
  if (!['pending', 'active', 'disabled'].includes(status)) throw fail(400, 'Unknown status');
  if (u.id === req.user.id && (role !== 'admin' || status !== 'active')) throw fail(400, 'You cannot demote or disable yourself');
  if (u.role === 'admin' && role !== 'admin') {
    const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").get().n;
    if (admins <= 1) throw fail(400, 'Keep at least one admin');
  }
  let perms = req.body.permissions;
  if (req.body.role && req.body.role !== u.role && !perms) perms = ROLE_PRESETS[role];
  perms = Array.isArray(perms) ? perms.filter((p) => PERMISSIONS[p]) : userPerms(u);
  db.prepare('UPDATE users SET role = ?, status = ?, permissions = ? WHERE id = ?').run(role, status, JSON.stringify(perms), u.id);
  if (req.body.password) {
    if (String(req.body.password).length < 8) throw fail(400, 'Password must be at least 8 characters');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(String(req.body.password), 12), u.id);
  }
  log(null, 'info', `${req.user.username} updated user ${u.username}: role=${role} status=${status}`);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)) });
}));

app.delete('/api/users/:id', requireAuth, requirePerm('users.manage'), h(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw fail(404, 'User not found');
  if (u.id === req.user.id) throw fail(400, 'You cannot delete yourself');
  for (const a of db.prepare('SELECT id FROM accounts WHERE owner_user_id = ?').all(u.id)) await manager.remove(a.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- accounts
function accessibleAccounts(u) {
  if (can(u, 'accounts.all')) return db.prepare('SELECT * FROM accounts ORDER BY id').all();
  return db.prepare(`SELECT a.* FROM accounts a WHERE a.owner_user_id = ?
    UNION SELECT a.* FROM accounts a JOIN account_members m ON m.account_id = a.id WHERE m.user_id = ? ORDER BY id`).all(u.id, u.id);
}
function accountAccess(u, acc) {
  if (!acc) return null;
  if (can(u, 'accounts.all') || acc.owner_user_id === u.id) return { view: true, control: true, owner: acc.owner_user_id === u.id };
  const m = db.prepare('SELECT * FROM account_members WHERE account_id = ? AND user_id = ?').get(acc.id, u.id);
  return m ? { view: true, control: !!m.can_control, owner: false } : null;
}
function loadAccount(req, { control = false } = {}) {
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.params.id);
  const access = accountAccess(req.user, acc);
  if (!access) throw fail(404, 'Account not found');
  if (control && !access.control) throw fail(403, 'You can only view this account');
  return acc;
}
function publicAccount(acc, u) {
  const { session, engine } = manager.get(acc.id);
  const owner = db.prepare('SELECT username FROM users WHERE id = ?').get(acc.owner_user_id);
  const access = accountAccess(u, acc);
  return {
    id: acc.id, label: acc.label, phone: acc.phone.replace(/\d(?=\d{3})/g, '•'), api_id: acc.api_id,
    tg_user_id: acc.tg_user_id, tg_name: acc.tg_name, auth_state: acc.auth_state, escrow_mode: acc.escrow_mode,
    owner: owner?.username, access,
    settings: normalizeSettings(JSON.parse(acc.settings || '{}')),
    members: db.prepare('SELECT u.id, u.username, m.can_control FROM account_members m JOIN users u ON u.id = m.user_id WHERE m.account_id = ?').all(acc.id),
    telegram: session.publicState(),
    engine: engine.publicState(),
  };
}

app.get('/api/accounts', requireAuth, (req, res) => {
  res.json({ accounts: accessibleAccounts(req.user).map((a) => publicAccount(a, req.user)), defaults: DEFAULT_SETTINGS, durations: ALLOWED_DURATIONS_H });
});

app.post('/api/accounts', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const label = String(req.body.label || '').trim().slice(0, 60) || 'My account';
  const apiId = Number(req.body.api_id);
  const apiHash = String(req.body.api_hash || '').trim();
  const phone = String(req.body.phone || '').replace(/[^\d+]/g, '');
  if (!Number.isInteger(apiId) || apiId <= 0) throw fail(400, 'api_id must be a number (from my.telegram.org)');
  if (!/^[a-f0-9]{32}$/i.test(apiHash)) throw fail(400, 'api_hash must be the 32-character hash from my.telegram.org');
  if (!/^\+?\d{7,15}$/.test(phone)) throw fail(400, 'Phone must be in international format, e.g. +9647701234567');
  const r = db.prepare('INSERT INTO accounts (owner_user_id, label, api_id, api_hash, phone, settings, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.user.id, label, apiId, apiHash, phone, JSON.stringify(DEFAULT_SETTINGS), Date.now());
  log(r.lastInsertRowid, 'info', `Account "${label}" added by ${req.user.username}`);
  res.json({ account: publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(r.lastInsertRowid), req.user) });
}));

app.delete('/api/accounts/:id', requireAuth, h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  if (!accountAccess(req.user, acc).owner && !can(req.user, 'accounts.all')) throw fail(403, 'Only the owner can delete this account');
  await manager.remove(acc.id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(acc.id);
  res.json({ ok: true });
}));

app.post('/api/accounts/:id/connect', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { session } = manager.get(acc.id);
  if (session.state === 'error') session.state = 'stopped';
  session.start().catch((e) => log(acc.id, 'error', `Connect failed: ${e.message}`));
  await new Promise((r) => setTimeout(r, 1500));
  res.json({ account: publicAccount(acc, req.user) });
}));

app.post('/api/accounts/:id/auth', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { session } = manager.get(acc.id);
  session.answer(String(req.body.value || ''));
  await new Promise((r) => setTimeout(r, 2500));
  res.json({ account: publicAccount(acc, req.user) });
}));

app.post('/api/accounts/:id/disconnect', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { session, engine } = manager.get(acc.id);
  engine.stop();
  await session.stop();
  res.json({ account: publicAccount(acc, req.user) });
}));

app.post('/api/accounts/:id/logout', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { session, engine } = manager.get(acc.id);
  engine.stop();
  await session.logout();
  res.json({ account: publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(acc.id), req.user) });
}));

app.patch('/api/accounts/:id/settings', requireAuth, requirePerm('settings.edit'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const before = normalizeSettings(JSON.parse(acc.settings || '{}'));
  const next = normalizeSettings(req.body || {}, before);
  db.prepare('UPDATE accounts SET settings = ? WHERE id = ?').run(JSON.stringify(next), acc.id);
  if (before.dryRun !== next.dryRun) log(acc.id, 'warn', `${req.user.username} switched to ${next.dryRun ? 'DRY RUN' : 'LIVE mode, real offers will be sent'}`);
  else log(acc.id, 'info', `${req.user.username} changed settings`);
  res.json({ account: publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(acc.id), req.user) });
}));

app.post('/api/accounts/:id/engine', requireAuth, requirePerm('engine.control'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { engine } = manager.get(acc.id);
  if (req.body.action === 'start') {
    if (acc.auth_state !== 'authorized') throw fail(400, 'Connect the Telegram account first');
    engine.start();
  } else if (req.body.action === 'stop') engine.stop();
  else throw fail(400, 'action must be start or stop');
  res.json({ account: publicAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(acc.id), req.user) });
}));

app.post('/api/accounts/:id/members', requireAuth, h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  if (!accountAccess(req.user, acc).owner && !can(req.user, 'accounts.all')) throw fail(403, 'Only the owner can share this account');
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(req.body.username || '').trim());
  if (!u) throw fail(404, 'No such user');
  if (req.body.remove) db.prepare('DELETE FROM account_members WHERE account_id = ? AND user_id = ?').run(acc.id, u.id);
  else db.prepare('INSERT OR REPLACE INTO account_members (account_id, user_id, can_control) VALUES (?, ?, ?)').run(acc.id, u.id, req.body.can_control ? 1 : 0);
  res.json({ account: publicAccount(acc, req.user) });
}));

// ------------------------------------------------------------ stats/offers
function scopeIds(req) {
  const ids = accessibleAccounts(req.user).map((a) => a.id);
  const want = req.query.account && req.query.account !== 'all' ? Number(req.query.account) : null;
  if (want) return ids.includes(want) ? [want] : [];
  return ids;
}
const inList = (ids) => (ids.length ? ids.join(',') : '-1'); // ids are integers from the DB

app.get('/api/stats', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  const ids = scopeIds(req);
  const dry = req.query.mode === 'dry' ? 1 : 0;
  const rows = db.prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(price_stars),0) AS stars,
      COALESCE(SUM(COALESCE(value_cents_accept, value_cents_offer)),0) AS value_cents,
      COALESCE(SUM(price_stars * star_usd_rate * 100),0) AS cost_cents
    FROM offers WHERE account_id IN (${inList(ids)}) AND dry_run = ? GROUP BY status`).all(dry);
  const by = Object.fromEntries(rows.map((r) => [r.status, r]));
  const n = (s) => by[s]?.n || 0;
  const acc = by.accepted || { n: 0, stars: 0, value_cents: 0, cost_cents: 0 };
  const decided = n('accepted') + n('rejected') + n('expired');
  const today = db.prepare(`SELECT COUNT(*) AS n FROM offers WHERE account_id IN (${inList(ids)}) AND dry_run = ? AND status != 'failed' AND sent_at >= ?`).get(dry, startOfDay()).n;
  const days = Number(req.query.days) > 0 ? Math.min(90, Number(req.query.days)) : 14;
  const series = db.prepare(`SELECT date(sent_at/1000, 'unixepoch', 'localtime') AS day, status, COUNT(*) AS n
    FROM offers WHERE account_id IN (${inList(ids)}) AND dry_run = ? AND sent_at >= ? GROUP BY day, status ORDER BY day`)
    .all(dry, startOfDay() - (days - 1) * 86400e3);
  res.json({
    totals: {
      sent: n('pending') + n('accepted') + n('rejected') + n('expired') + n('sending'),
      pending: n('pending') + n('sending'), accepted: n('accepted'), rejected: n('rejected'),
      expired: n('expired'), failed: n('failed'), dryRun: n('dry_run'), today,
      acceptRate: decided ? n('accepted') / decided : null,
      starsSpent: acc.stars, costCents: Math.round(acc.cost_cents),
      valueCents: acc.value_cents, profitCents: Math.round(acc.value_cents - acc.cost_cents),
      dryRunValueCents: by.dry_run?.value_cents || 0,
    },
    series, days,
  });
});

app.get('/api/offers', requireAuth, requirePerm('offers.view'), (req, res) => {
  const ids = scopeIds(req);
  const where = [`o.account_id IN (${inList(ids)})`];
  const params = [];
  if (req.query.status && req.query.status !== 'all') { where.push('o.status = ?'); params.push(String(req.query.status)); }
  if (req.query.q) { where.push('(o.gift_name LIKE ? OR o.owner_name LIKE ?)'); params.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  const limit = Math.min(500, Number(req.query.limit) || 100);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM offers o WHERE ${where.join(' AND ')}`).get(...params).n;
  const offers = db.prepare(`SELECT o.*, a.label AS account_label FROM offers o JOIN accounts a ON a.id = o.account_id
    WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ total, offers });
});

app.get('/api/logs', requireAuth, requirePerm('logs.view'), (req, res) => {
  const ids = scopeIds(req);
  const includeApp = can(req.user, 'users.manage') && (!req.query.account || req.query.account === 'all');
  const where = [`(l.account_id IN (${inList(ids)}) ${includeApp ? 'OR l.account_id IS NULL' : ''})`];
  const params = [];
  if (['info', 'warn', 'error'].includes(req.query.level)) { where.push('l.level = ?'); params.push(req.query.level); }
  if (req.query.q) { where.push('l.msg LIKE ?'); params.push(`%${req.query.q}%`); }
  const limit = Math.min(500, Number(req.query.limit) || 50);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM logs l WHERE ${where.join(' AND ')}`).get(...params).n;
  const rows = db.prepare(`SELECT l.*, a.label AS account_label FROM logs l LEFT JOIN accounts a ON a.id = l.account_id
    WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ total, logs: rows });
});

// Telegram Star transactions of one account (cursor-paginated by Telegram).
function describeTxType(t) {
  if (!t?._) return 'Transaction';
  const name = t._.replace(/^starTransactionType/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  return name || 'Transaction';
}
app.get('/api/accounts/:id/transactions', requireAuth, requirePerm('dashboard.view'), h(async (req, res) => {
  const acc = loadAccount(req);
  const { session } = manager.get(acc.id);
  if (!session.ready || !session.me) throw fail(400, 'Connect this Telegram account to see its Star transactions');
  const want = { in: 'Incoming', out: 'Outgoing' }[req.query.direction];
  const query = (dirType) => session.invoke({
    _: 'getStarTransactions',
    owner_id: { _: 'messageSenderUser', user_id: session.me.id },
    subscription_id: '',
    direction: dirType ? { _: dirType } : null,
    offset: String(req.query.offset || ''),
    limit: Math.min(100, Math.max(1, Number(req.query.limit) || 25)),
  });
  // Newer TDLib names the filter transactionDirection*, older starTransactionDirection*.
  const r = await query(want && `transactionDirection${want}`)
    .catch((e) => (want ? query(`starTransactionDirection${want}`) : Promise.reject(e)))
    .catch((e) => { throw fail(400, `Telegram: ${e.message}`); });
  if (r.star_amount) session._setBalance(r.star_amount);
  res.json({
    balance: Number(r.star_amount?.star_count ?? session.balance ?? 0),
    next_offset: r.next_offset || '',
    transactions: (r.transactions || []).map((t) => {
      const amt = Number(t.star_amount?.star_count || 0) + Number(t.star_amount?.nanostar_count || 0) / 1e9;
      const gift = t.type?.gift?.name || t.type?.gift?.gift?.name || t.type?.upgraded_gift?.name || null;
      const peer = t.type?.user_id || t.type?.chat_id || null;
      return { id: t.id, date: t.date * 1000, stars: amt, is_refund: !!t.is_refund, type: describeTxType(t.type), gift, peer };
    }),
  });
}));

// -------------------------------------------------------------- collections
function readySession(req, accountId) {
  req.params.id = accountId;
  const acc = loadAccount(req, { control: true });
  const { session } = manager.get(acc.id);
  if (!session.ready) throw fail(400, 'That Telegram account is not connected');
  return { acc, session, settings: normalizeSettings(JSON.parse(acc.settings || '{}')) };
}

app.get('/api/collections', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  res.json({ collections: db.prepare('SELECT * FROM collections ORDER BY valid DESC, COALESCE(floor_usd_cents, 0) DESC, prefix').all() });
});

let syncRunning = false;
app.post('/api/collections/sync', requireAuth, requirePerm('collections.manage'), h(async (req, res) => {
  if (syncRunning) throw fail(409, 'A sync is already running');
  const { session, settings } = readySession(req, req.body.accountId);
  syncRunning = true;
  syncCollections(session, settings).catch((e) => log(session.accountId, 'error', `Sync failed: ${e.message}`)).finally(() => { syncRunning = false; });
  res.json({ ok: true, message: 'Sync started; it takes a few minutes. Refresh the list to see progress.' });
}));

app.post('/api/collections', requireAuth, requirePerm('collections.manage'), h(async (req, res) => {
  const prefix = String(req.body.prefix || '').trim().replace(/-\d+$/, '').replace(/^https?:\/\/t\.me\/nft\//i, '');
  if (!/^[A-Za-z0-9]{2,64}$/.test(prefix)) throw fail(400, 'Use the gift name as in t.me/nft/<Name>-123, e.g. PlushPepe');
  const { session, settings } = readySession(req, req.body.accountId);
  try {
    const row = await syncOneCollection(session, prefix, settings);
    db.prepare('UPDATE collections SET enabled = 1 WHERE prefix = ?').run(prefix);
    res.json({ collection: row });
  } catch (e) { throw fail(400, `Telegram: ${e.message}`); }
}));

app.patch('/api/collections/:id', requireAuth, requirePerm('collections.manage'), (req, res) => {
  db.prepare('UPDATE collections SET enabled = ? WHERE id = ?').run(req.body.enabled ? 1 : 0, req.params.id);
  res.json({ ok: true });
});

// Look at one gift exactly as the engine sees it (for checking value units).
app.post('/api/tools/gift', requireAuth, requirePerm('dashboard.view'), h(async (req, res) => {
  const name = String(req.body.name || '').trim().replace(/^https?:\/\/t\.me\/nft\//i, '');
  if (!/^[A-Za-z0-9]+-\d+$/.test(name)) throw fail(400, 'Use a gift name like DeskCalendar-1350');
  const { session, settings } = readySession(req, req.body.accountId);
  const gift = await session.invoke({ _: 'getUpgradedGift', name }).catch((e) => { throw fail(400, `Telegram: ${e.message}`); });
  const valueInfo = await session.invoke({ _: 'getUpgradedGiftValueInfo', name }).catch(() => null);
  const ev = evaluateGift(gift, settings, session.me?.id);
  saveGift(gift, ev);
  res.json({
    name, title: gift.title, number: gift.number,
    owner: gift.owner_name, owner_id: gift.owner_id, owner_address: gift.owner_address, gift_address: gift.gift_address,
    on_sale: !!gift.resale_parameters, resale_parameters: gift.resale_parameters,
    can_send_purchase_offer: gift.can_send_purchase_offer,
    raw_value: { value_currency: gift.value_currency, value_amount: gift.value_amount, value_usd_amount: gift.value_usd_amount },
    interpreted_usd: ev.cents / 100, valueInfo,
    verdict: ev.eligible ? 'TARGET: matches all filters' : `SKIP: ${ev.reason}`,
  });
}));

// SPA fallback
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// -------------------------------------------------------------------- boot
const server = app.listen(PORT, HOST, () => {
  log(null, 'info', `Dashboard running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  manager.boot().catch((e) => log(null, 'error', `Boot failed: ${e.message}`));
});

async function shutdown() {
  log(null, 'info', 'Shutting down');
  server.close();
  await manager.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log(null, 'error', `Unhandled: ${e?.message || e}`));
