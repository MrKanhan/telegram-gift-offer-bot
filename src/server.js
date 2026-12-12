'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { db, log, DATA_DIR, setState } = require('./db');
const { PERMISSIONS, ROLE_PRESETS, DEFAULT_SETTINGS, ALLOWED_DURATIONS_H, normalizeSettings, parseUsernames } = require('./config');
const manager = require('./manager');
const checker = require('./checker');
const { TgSession } = require('./telegram');
const { evaluateGift, saveGift, syncCollections, syncOneCollection, sleep } = require('./gifts');
const { startOfDay } = require('./engine');

// Passenger (cPanel) may hand over a socket path instead of a port number.
const PORT = /^\d+$/.test(String(process.env.PORT || '')) ? Number(process.env.PORT) : (process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const flag = (v) => ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());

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
if (flag(process.env.TRUST_PROXY)) app.set('trust proxy', 1);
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
// Username lists can be large text files; every other request stays small.
const jsonSmall = express.json({ limit: '100kb' });
const jsonLarge = express.json({ limit: '25mb' });
app.use((req, res, next) => (/^\/api\/accounts\/\d+\/targets\/import$/.test(req.path) ? jsonLarge : jsonSmall)(req, res, next));
app.use(session({
  store: new SqliteStore(),
  secret: sessionSecret(),
  name: 'gob.sid',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'strict', secure: flag(process.env.COOKIE_SECURE), maxAge: 7 * 86400e3 },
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
  const { engine } = manager.get(acc.id);
  const owner = db.prepare('SELECT username FROM users WHERE id = ?').get(acc.owner_user_id);
  const access = accountAccess(u, acc);
  return {
    id: acc.id, label: acc.label, phone: acc.phone.replace(/\d(?=\d{3})/g, '•'), api_id: acc.api_id,
    tg_user_id: acc.tg_user_id, tg_name: acc.tg_name, auth_state: acc.auth_state, escrow_mode: acc.escrow_mode,
    owner: owner?.username, access,
    settings: normalizeSettings(JSON.parse(acc.settings || '{}')),
    members: db.prepare('SELECT u.id, u.username, m.can_control FROM account_members m JOIN users u ON u.id = m.user_id WHERE m.account_id = ?').all(acc.id),
    telegram: manager.telegramState(acc),
    engine: engine.publicState(),
    mode: manager.CRON ? 'cron' : 'worker',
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

const fresh = (id) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

app.post('/api/accounts/:id/connect', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  manager.connect(acc.id);
  await pause(2000);
  res.json({ account: publicAccount(fresh(acc.id), req.user) });
}));

app.post('/api/accounts/:id/auth', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  try { TgSession.submitAnswer(acc.id, String(req.body.value || '')); } catch (e) { throw fail(400, e.message); }
  await pause(3000);
  res.json({ account: publicAccount(fresh(acc.id), req.user) });
}));

app.post('/api/accounts/:id/disconnect', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  await manager.disconnect(acc.id);
  res.json({ account: publicAccount(fresh(acc.id), req.user) });
}));

app.post('/api/accounts/:id/logout', requireAuth, requirePerm('accounts.own'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  await manager.logout(acc.id);
  res.json({ account: publicAccount(fresh(acc.id), req.user) });
}));

app.patch('/api/accounts/:id/settings', requireAuth, requirePerm('settings.edit'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const before = normalizeSettings(JSON.parse(acc.settings || '{}'));
  const { autoRelistSince: _fromClient, ...input } = req.body || {}; // server-managed, never from the client
  const next = normalizeSettings(input, before);
  // Auto-sell applies to gifts bought from now on; older ones are listed only with "List now".
  if (next.autoRelist && !before.autoRelist) next.autoRelistSince = Date.now();
  db.prepare('UPDATE accounts SET settings = ? WHERE id = ?').run(JSON.stringify(next), acc.id);
  if (before.dryRun !== next.dryRun) log(acc.id, 'warn', `${req.user.username} switched to ${next.dryRun ? 'DRY RUN' : 'LIVE mode, real offers will be sent'}`);
  else log(acc.id, 'info', `${req.user.username} changed settings`);
  if (before.autoRelist !== next.autoRelist) {
    log(acc.id, 'info', next.autoRelist
      ? `${req.user.username} turned on auto-sell: gifts bought through accepted offers from now on are listed ${next.relistDiscountPct}% below the cheapest Stars listing`
      : `${req.user.username} turned off auto-sell`);
  }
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
    resale: resaleTotals(ids),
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

/** Send a failed offer again, right away, from the account that sent it. */
app.post('/api/offers/:oid/resend', requireAuth, requirePerm('engine.control'), h(async (req, res) => {
  const offer = db.prepare('SELECT account_id FROM offers WHERE id = ?').get(req.params.oid);
  if (!offer) throw fail(404, 'Offer not found');
  req.params.id = offer.account_id;
  const acc = loadAccount(req, { control: true });
  if (acc.auth_state !== 'authorized') throw fail(400, 'That Telegram account is not connected');
  const updated = await manager.withSession(acc.id, () => manager.get(acc.id).engine.resendOffer(Number(req.params.oid), req.user.username));
  res.json({ offer: updated });
}));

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
  if (acc.auth_state !== 'authorized') throw fail(400, 'Connect this Telegram account to see its Star transactions');
  const want = { in: 'Incoming', out: 'Outgoing' }[req.query.direction];
  const r = await manager.withSession(acc.id, async (session) => {
    const query = (dirType) => session.invoke({
      _: 'getStarTransactions',
      owner_id: { _: 'messageSenderUser', user_id: session.me.id },
      subscription_id: '',
      direction: dirType ? { _: dirType } : null,
      offset: String(req.query.offset || ''),
      limit: Math.min(100, Math.max(1, Number(req.query.limit) || 25)),
    });
    // Newer TDLib names the filter transactionDirection*, older starTransactionDirection*.
    const out = await query(want && `transactionDirection${want}`)
      .catch((e) => (want ? query(`starTransactionDirection${want}`) : Promise.reject(e)))
      .catch((e) => { throw fail(400, `Telegram: ${e.message}`); });
    if (out.star_amount) session._setBalance(out.star_amount);
    return out;
  });
  res.json({
    balance: Number(r.star_amount?.star_count ?? fresh(acc.id).star_balance ?? 0),
    next_offset: r.next_offset || '',
    transactions: (r.transactions || []).map((t) => {
      const amt = Number(t.star_amount?.star_count || 0) + Number(t.star_amount?.nanostar_count || 0) / 1e9;
      const gift = t.type?.gift?.name || t.type?.gift?.gift?.name || t.type?.upgraded_gift?.name || null;
      const peer = t.type?.user_id || t.type?.chat_id || null;
      return { id: t.id, date: t.date * 1000, stars: amt, is_refund: !!t.is_refund, type: describeTxType(t.type), gift, peer };
    }),
  });
}));

// --------------------------------------------------------- username targets
const TARGET_STATUSES = ['pending', 'gifts', 'no_gifts', 'not_found', 'not_user', 'error'];
// "valid" = confirmed on Telegram to be a real person (by "Check on Telegram" or the engine).
const VALID_SQL = "t.tg_user_id IS NOT NULL AND t.status IN ('pending', 'gifts', 'no_gifts')";
function targetFilter(status, where, params) {
  if (status === 'valid') where.push(VALID_SQL);
  else if (TARGET_STATUSES.includes(status)) { where.push('t.status = ?'); params.push(status); }
}
/**
 * Insert usernames into an account's list; returns how many were new. Each
 * entry is a username, or { username, uid, name } when the Telegram id is
 * known: then "Check on Telegram" and the engine skip the username lookup.
 */
function addTargets(accountId, usernames, source) {
  const ins = db.prepare('INSERT OR IGNORE INTO targets (account_id, username, tg_user_id, name, source, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  // Already in the list without an id: save the id, so its check skips the lookup too.
  const fill = db.prepare("UPDATE targets SET tg_user_id = ?, name = COALESCE(name, ?) WHERE account_id = ? AND username = ? AND tg_user_id IS NULL AND status = 'pending'");
  const now = Date.now();
  let added = 0;
  db.transaction(() => {
    for (const u of usernames) {
      const t = typeof u === 'string' ? { username: u } : u;
      const n = ins.run(accountId, t.username, t.uid ?? null, t.name ?? null, source, now).changes;
      added += n;
      if (!n && t.uid) fill.run(t.uid, t.name ?? null, accountId, t.username);
    }
  })();
  return added;
}

app.get('/api/accounts/:id/targets', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  const acc = loadAccount(req);
  const counts = Object.fromEntries(TARGET_STATUSES.map((s) => [s, 0]));
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM targets WHERE account_id = ? GROUP BY status').all(acc.id)) counts[r.status] = r.n;
  counts.all = Object.values(counts).reduce((a, b) => a + b, 0);
  counts.valid = db.prepare(`SELECT COUNT(*) AS n FROM targets t WHERE t.account_id = ? AND ${VALID_SQL}`).get(acc.id).n;
  const where = ['t.account_id = ?']; const params = [acc.id];
  targetFilter(req.query.status, where, params);
  if (req.query.q) { where.push('(t.username LIKE ? OR t.name LIKE ?)'); params.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  const limit = Math.min(500, Number(req.query.limit) || 50);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM targets t WHERE ${where.join(' AND ')}`).get(...params).n;
  const order = req.query.status === 'pending' ? 't.id' : 'COALESCE(t.checked_at, 0) DESC, t.id';
  const rows = db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM offers o WHERE o.account_id = t.account_id AND o.owner_tg_id = t.tg_user_id
      AND o.dry_run = 0 AND o.status != 'failed') AS offers
    FROM targets t WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const found = db.prepare('SELECT COALESCE(SUM(upgraded), 0) AS u, COALESCE(SUM(eligible), 0) AS e FROM targets WHERE account_id = ?').get(acc.id);
  const offersSent = db.prepare(`SELECT COUNT(*) AS n FROM offers WHERE account_id = ? AND dry_run = 0 AND status != 'failed'
    AND owner_tg_id IN (SELECT tg_user_id FROM targets WHERE account_id = ? AND tg_user_id IS NOT NULL)`).get(acc.id, acc.id).n;
  const verified = db.prepare("SELECT COUNT(*) AS n FROM targets WHERE account_id = ? AND status = 'pending' AND tg_user_id IS NOT NULL").get(acc.id).n;
  res.json({ counts, total, targets: rows, upgradedFound: found.u, eligibleFound: found.e, offersSent, verified, check: checker.state(acc.id) });
});

// Download the usernames of one tab (or all) as a .txt file, one per line.
app.get('/api/accounts/:id/targets/export', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  const acc = loadAccount(req);
  const status = String(req.query.status || 'all');
  const where = ['t.account_id = ?']; const params = [acc.id];
  targetFilter(status, where, params);
  const rows = db.prepare(`SELECT t.username FROM targets t WHERE ${where.join(' AND ')} ORDER BY t.id`).all(...params);
  const safe = String(acc.label).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'account';
  res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="usernames-${safe}-${status}.txt"` });
  res.send(rows.map((r) => r.username).join('\n') + (rows.length ? '\n' : ''));
});

// Check on Telegram: look up each unchecked username, delete the ones that do not exist.
app.post('/api/accounts/:id/targets/check', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const action = String(req.body.action || '');
  if (action === 'start') {
    if (acc.auth_state !== 'authorized') throw fail(400, 'Connect this Telegram account first');
    return res.json(checker.start(acc.id, req.user.username));
  }
  if (action === 'stop') return res.json(checker.stop(acc.id));
  throw fail(400, 'action must be start or stop');
}));

app.post('/api/accounts/:id/targets/import', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const { valid, invalid, duplicates } = parseUsernames(req.body.text);
  if (!valid.length) throw fail(400, invalid.length ? `No valid usernames found (${invalid.length} invalid, e.g. "${invalid[0]}")` : 'No usernames found. Put one per line, or separate them with commas.');
  const added = addTargets(acc.id, valid, 'import');
  const total = db.prepare('SELECT COUNT(*) AS n FROM targets WHERE account_id = ?').get(acc.id).n;
  log(acc.id, 'info', `${req.user.username} imported ${added} new username(s); ${valid.length - added} were already in the list, ${invalid.length} invalid`);
  res.json({ found: valid.length, added, already: valid.length - added, duplicates, invalid: invalid.length, invalidSamples: invalid.slice(0, 10), total });
}));

/**
 * Collect usernames from a public group and save them to the account's target
 * list (source = the group). Two ways to find people:
 *   members:  the group's member list (only if the group shows it; Telegram
 *             caps how many members a non-admin can page through)
 *   messages: the people who wrote the group's recent messages (works when the
 *             member list is hidden). A channel is read through its linked
 *             discussion group, where comments are posted.
 * mode "auto" uses the member list when visible, otherwise the messages.
 */
const MEMBER_PAGE = 200;
const HISTORY_PAGE = 100;
const pace = () => sleep(800 + Math.round(Math.random() * 700)); // gentle paging, avoids flood limits

async function groupMemberIds(session, sgId, max) {
  const ids = [];
  for (let offset = 0; offset < max; offset += MEMBER_PAGE) {
    const page = await session.invoke({
      _: 'getSupergroupMembers', supergroup_id: sgId, filter: { _: 'supergroupMembersFilterRecent' },
      offset, limit: Math.min(MEMBER_PAGE, max - offset),
    });
    const members = page.members || [];
    for (const m of members) if (m.member_id?._ === 'messageSenderUser') ids.push(m.member_id.user_id);
    if (members.length < MEMBER_PAGE) break;
    await pace();
  }
  return { ids, read: ids.length };
}

/** Senders of the newest `max` messages, newest first. */
async function groupChatterIds(session, chatId, max) {
  const ids = [];
  let from = 0; let read = 0; let empty = 0;
  while (read < max && empty < 2) {
    const page = await session.invoke({
      _: 'getChatHistory', chat_id: chatId, from_message_id: from, offset: 0,
      limit: Math.min(HISTORY_PAGE, max - read), only_local: false,
    });
    const msgs = (page.messages || []).filter((m) => m.id !== from);
    if (!msgs.length) { empty++; continue; } // TDLib can return an empty first page; one retry, then stop
    empty = 0;
    for (const m of msgs) if (m.sender_id?._ === 'messageSenderUser') ids.push(m.sender_id.user_id);
    read += msgs.length;
    from = msgs[msgs.length - 1].id;
    await pace();
  }
  return { ids, read };
}

app.post('/api/accounts/:id/targets/from-group', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const raw = String(req.body.group || '').trim();
  if (/(?:t|telegram)\.me\/(?:joinchat\/|\+)/i.test(raw) || raw.startsWith('+')) throw fail(400, 'That is a private invite link. Only public groups (t.me/name or @name) can be read.');
  const name = raw.replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '').replace(/^@+/, '').replace(/[/?#].*$/, '');
  if (!/^[a-z][a-z0-9_]{3,31}$/i.test(name)) throw fail(400, 'Enter a public group link (t.me/groupname) or @groupname');
  const mode = ['auto', 'members', 'messages'].includes(req.body.mode) ? req.body.mode : 'auto';
  const max = Math.min(10000, Math.max(100, Math.round(Number(req.body.limit) || 2000)));

  const result = await manager.withSession(acc.id, async (session) => {
    if (session.flooded) throw fail(429, `Telegram rate limit: try again after ${new Date(session.floodUntil).toLocaleTimeString()}`);
    let chat = await session.invoke({ _: 'searchPublicChat', username: name }).catch((e) => {
      if (/USERNAME_NOT_OCCUPIED|USERNAME_INVALID|not found/i.test(e.message || '')) throw fail(404, `@${name} was not found`);
      throw e;
    });
    if (chat.type?._ !== 'chatTypeSupergroup') throw fail(400, `@${name} is not a group (it is a ${chat.type?._ === 'chatTypePrivate' ? 'user or bot' : 'chat Telegram does not share members of'})`);
    let full = await session.invoke({ _: 'getSupergroupFullInfo', supergroup_id: chat.type.supergroup_id });
    let via = '';
    if (chat.type.is_channel) {
      // Subscribers are visible only to admins; the comments live in the linked discussion group.
      if (!full.linked_chat_id) throw fail(400, `@${name} is a channel without a discussion group. Telegram shows channel subscribers only to its admins.`);
      if (mode === 'members') throw fail(400, `@${name} is a channel. Choose "People who chat" to read the comments in its discussion group.`);
      const channelTitle = chat.title;
      chat = await session.invoke({ _: 'getChat', chat_id: full.linked_chat_id });
      full = await session.invoke({ _: 'getSupergroupFullInfo', supergroup_id: chat.type.supergroup_id });
      via = ` (discussion group of ${channelTitle})`;
    }
    const membersVisible = full.can_get_members && !full.has_hidden_members;
    if (mode === 'members' && !membersVisible) throw fail(400, `${chat.title} hides its member list. Choose "People who chat" to collect the people who write in it.`);
    const used = mode === 'messages' || (mode === 'auto' && !membersVisible) ? 'messages' : 'members';

    const { ids, read } = used === 'members'
      ? await groupMemberIds(session, chat.type.supergroup_id, max)
      : await groupChatterIds(session, chat.id, max);
    if (used === 'messages' && !read) throw fail(400, `Telegram returned no messages for ${chat.title}. The group may only show its messages to members.`);

    const myId = session.me?.id;
    const seen = new Set();
    const people = [];
    let bots = 0; let noUsername = 0;
    for (const uid of ids) {
      if (uid === myId || seen.has(uid)) continue;
      seen.add(uid);
      const u = await session.invoke({ _: 'getUser', user_id: uid }).catch(() => null);
      if (!u || u.type?._ !== 'userTypeRegular') { bots++; continue; }
      const un = u.usernames?.active_usernames?.[0];
      if (!un) { noUsername++; continue; }
      people.push({ username: un.toLowerCase(), uid, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || null });
    }
    return { title: chat.title + via, mode: used, memberCount: full.member_count, read, people: seen.size, bots, noUsername, found: people };
  }, { waitMs: 60e3 });

  // Save straight into the list, tagged with the group they came from.
  const { found, ...summary } = result;
  const added = addTargets(acc.id, found, `@${name}`);
  const what = result.mode === 'members' ? `${result.read} member(s)` : `${result.read} message(s) from ${result.people} people`;
  log(acc.id, 'info', `${req.user.username} read ${what} in ${result.title} (@${name}): ${found.length} username(s) found, ${added} new saved to the list`);
  res.json({ ...summary, found: found.length, added, already: found.length - added });
}));

app.post('/api/accounts/:id/targets/requeue', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const which = String(req.body.status || '');
  const statuses = which === 'checked' ? ['gifts', 'no_gifts', 'error'] : ['gifts', 'no_gifts', 'error', 'not_found'].includes(which) ? [which] : null;
  if (!statuses) throw fail(400, 'status must be gifts, no_gifts, error, not_found or checked');
  const r = db.prepare(`UPDATE targets SET status = 'pending', error = NULL WHERE account_id = ? AND status IN (${statuses.map(() => '?').join(',')})`)
    .run(acc.id, ...statuses);
  log(acc.id, 'info', `${req.user.username} queued ${r.changes} username(s) to be checked again`);
  res.json({ requeued: r.changes });
}));

app.delete('/api/accounts/:id/targets', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const acc = loadAccount(req, { control: true });
  const which = String(req.body.status || 'all');
  // "invalid" = usernames Telegram reported as missing, or as not a person.
  if (!['all', 'invalid', 'valid', ...TARGET_STATUSES].includes(which)) throw fail(400, 'Unknown status');
  const where = ['t.account_id = ?']; const params = [acc.id];
  if (which === 'invalid') where.push("t.status IN ('not_found', 'not_user')");
  else targetFilter(which, where, params);
  const r = db.prepare(`DELETE FROM targets AS t WHERE ${where.join(' AND ')}`).run(...params);
  log(acc.id, 'info', `${req.user.username} removed ${r.changes} username(s)${which === 'all' ? '' : which === 'invalid' ? ' that were not found or not a person' : ` with status ${which}`}`);
  res.json({ removed: r.changes });
}));

// ------------------------------------------------------------------- resale
/** Profit counts only gifts that have sold: Stars received (after Telegram's fee) − Stars paid. */
function resaleTotals(ids) {
  const rows = db.prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(buy_stars), 0) AS buy, COALESCE(SUM(sold_net_stars), 0) AS net,
      COALESCE(SUM(fee_stars), 0) AS fee, COALESCE(SUM(list_stars), 0) AS list,
      COALESCE(SUM((COALESCE(sold_net_stars, 0) - buy_stars) * star_usd_rate * 100), 0) AS profit_cents
    FROM holdings WHERE account_id IN (${inList(ids)}) GROUP BY status`).all();
  const by = Object.fromEntries(rows.map((r) => [r.status, r]));
  const sold = by.sold || { n: 0, buy: 0, net: 0, fee: 0, profit_cents: 0 };
  return {
    waiting: by.waiting?.n || 0, listed: by.listed?.n || 0, kept: by.kept?.n || 0, sold: sold.n,
    problems: (by.failed?.n || 0) + (by.gone?.n || 0), listedStars: by.listed?.list || 0,
    revenueStars: sold.net, feeStars: sold.fee, costStars: sold.buy,
    profitStars: sold.net - sold.buy, profitCents: Math.round(sold.profit_cents),
  };
}

app.get('/api/holdings', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  const ids = scopeIds(req);
  const where = [`h.account_id IN (${inList(ids)})`]; const params = [];
  const st = String(req.query.status || 'all');
  if (['waiting', 'listed', 'sold', 'kept'].includes(st)) { where.push('h.status = ?'); params.push(st); }
  else if (st === 'problems') where.push("h.status IN ('failed','gone')");
  const limit = Math.min(500, Number(req.query.limit) || 25);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM holdings h WHERE ${where.join(' AND ')}`).get(...params).n;
  const rows = db.prepare(`SELECT h.*, a.label AS account_label FROM holdings h JOIN accounts a ON a.id = h.account_id
    WHERE ${where.join(' AND ')} ORDER BY h.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ total, holdings: rows, totals: resaleTotals(ids) });
});

app.post('/api/holdings/:hid/:action', requireAuth, requirePerm('targets.manage'), h(async (req, res) => {
  const hold = db.prepare('SELECT * FROM holdings WHERE id = ?').get(req.params.hid);
  if (!hold) throw fail(404, 'Not found');
  req.params.id = hold.account_id;
  loadAccount(req, { control: true });
  if (req.params.action === 'list') {
    if (!['waiting', 'kept', 'failed'].includes(hold.status)) throw fail(400, 'Only gifts that are not listed or sold can be listed');
    db.prepare("UPDATE holdings SET status = 'waiting', force_list = 1, next_try_at = NULL, attempts = 0, note = 'Listing requested' WHERE id = ?").run(hold.id);
  } else if (req.params.action === 'keep') {
    if (hold.status !== 'waiting') throw fail(400, 'Only gifts waiting to be listed can be kept');
    db.prepare("UPDATE holdings SET status = 'kept', force_list = 0, note = 'Kept: will not be listed' WHERE id = ?").run(hold.id);
  } else throw fail(400, 'action must be list or keep');
  manager.get(hold.account_id).engine.kick();
  log(hold.account_id, 'info', `${req.user.username} chose to ${req.params.action} ${hold.gift_name}`);
  res.json({ holding: db.prepare('SELECT * FROM holdings WHERE id = ?').get(hold.id) });
}));

// -------------------------------------------------------------- collections
/** The account (with control access) whose Telegram session a tool will use. */
function toolAccount(req, accountId) {
  req.params.id = accountId;
  const acc = loadAccount(req, { control: true });
  if (acc.auth_state !== 'authorized') throw fail(400, 'That Telegram account is not connected');
  return { acc, settings: normalizeSettings(JSON.parse(acc.settings || '{}')) };
}

app.get('/api/collections', requireAuth, requirePerm('dashboard.view'), (req, res) => {
  res.json({ collections: db.prepare('SELECT * FROM collections ORDER BY valid DESC, COALESCE(floor_usd_cents, 0) DESC, prefix').all() });
});

let syncRunning = false;
app.post('/api/collections/sync', requireAuth, requirePerm('collections.manage'), h(async (req, res) => {
  const { acc, settings } = toolAccount(req, req.body.accountId);
  if (manager.CRON) {
    // Long jobs belong to the cron worker; it resumes the sync across runs.
    setState('sync_started_at', Date.now());
    setState('sync_requested', '1');
    log(acc.id, 'info', `${req.user.username} requested a full collection sync (runs in the next cron runs)`);
    return res.json({ ok: true, message: 'Sync scheduled. The cron job will refresh collections over its next few runs.' });
  }
  if (syncRunning) throw fail(409, 'A sync is already running');
  syncRunning = true;
  manager.withSession(acc.id, (session) => syncCollections(session, settings))
    .catch((e) => log(acc.id, 'error', `Sync failed: ${e.message}`))
    .finally(() => { syncRunning = false; });
  res.json({ ok: true, message: 'Sync started; it takes a few minutes. Refresh the list to see progress.' });
}));

app.post('/api/collections', requireAuth, requirePerm('collections.manage'), h(async (req, res) => {
  const prefix = String(req.body.prefix || '').trim().replace(/-\d+$/, '').replace(/^https?:\/\/t\.me\/nft\//i, '');
  if (!/^[A-Za-z0-9]{2,64}$/.test(prefix)) throw fail(400, 'Use the gift name as in t.me/nft/<Name>-123, e.g. PlushPepe');
  const { acc, settings } = toolAccount(req, req.body.accountId);
  const row = await manager.withSession(acc.id, (session) => syncOneCollection(session, prefix, settings)
    .catch((e) => { throw fail(400, `Telegram: ${e.message}`); }));
  db.prepare('UPDATE collections SET enabled = 1 WHERE prefix = ?').run(prefix);
  res.json({ collection: row });
}));

app.patch('/api/collections/:id', requireAuth, requirePerm('collections.manage'), (req, res) => {
  db.prepare('UPDATE collections SET enabled = ? WHERE id = ?').run(req.body.enabled ? 1 : 0, req.params.id);
  res.json({ ok: true });
});

// Look at one gift exactly as the engine sees it (for checking value units).
app.post('/api/tools/gift', requireAuth, requirePerm('dashboard.view'), h(async (req, res) => {
  const name = String(req.body.name || '').trim().replace(/^https?:\/\/t\.me\/nft\//i, '');
  if (!/^[A-Za-z0-9]+-\d+$/.test(name)) throw fail(400, 'Use a gift name like DeskCalendar-1350');
  const { acc, settings } = toolAccount(req, req.body.accountId);
  const { gift, valueInfo, ev } = await manager.withSession(acc.id, async (session) => {
    const g = await session.invoke({ _: 'getUpgradedGift', name }).catch((e) => { throw fail(400, `Telegram: ${e.message}`); });
    const vi = await session.invoke({ _: 'getUpgradedGiftValueInfo', name }).catch(() => null);
    return { gift: g, valueInfo: vi, ev: evaluateGift(g, settings, session.me?.id) };
  });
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
  checker.stopAll();
  server.close();
  await manager.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log(null, 'error', `Unhandled: ${e?.message || e}`));
