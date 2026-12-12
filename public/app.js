'use strict';
/* Gift Offer Desk dashboard: plain JS, no build step, Telegram-style UI. */

const S = {
  user: null, perms: [], permDefs: {}, roles: {},
  accounts: [], defaults: {}, durations: [],
  route: 'overview', timer: null, authTab: 'login',
  offers: { status: 'all', q: '', offset: 0, limit: 25 },
  logs: { level: 'all', q: '', offset: 0, limit: 50 },
  tx: { accountId: null, direction: 'all', limit: 25, cursors: [''], page: 0 },
  targets: { accountId: null, status: 'all', q: '', offset: 0, limit: 50 },
  resale: { status: 'all', offset: 0, limit: 25 },
};

// ------------------------------------------------------------------ icons
const P = {
  menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
  chart: 'M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z',
  gift: 'M20 6h-2.18c.11-.31.18-.65.18-1 0-1.66-1.34-3-3-3-1.05 0-1.96.54-2.5 1.35l-.5.67-.5-.68C10.96 2.54 10.05 2 9 2 7.34 2 6 3.34 6 5c0 .35.07.69.18 1H4c-1.11 0-1.99.89-1.99 2L2 19c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2zm-5-2c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zM9 4c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm11 15H4v-2h16v2zm0-5H4V8h5.08L7 10.83 8.62 12 11 8.76l1-1.36 1 1.36L15.38 12 17 10.83 14.92 8H20v6z',
  star: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
  user: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z',
  grid: 'M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z',
  people: 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
  list: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
  logout: 'M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z',
  moon: 'M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9c0-.46-.04-.92-.1-1.36-.98 1.37-2.58 2.26-4.4 2.26-2.98 0-5.4-2.42-5.4-5.4 0-1.81.89-3.42 2.26-4.4-.44-.06-.9-.1-1.36-.1z',
  key: 'M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z',
  send: 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z',
  search: 'M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  left: 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z',
  right: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
  play: 'M8 5v14l11-7z',
  stop: 'M6 6h12v12H6z',
  refresh: 'M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  clock: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
  money: 'M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z',
  trend: 'M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z',
  shield: 'M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z',
  arrowIn: 'M20 5.41L18.59 4 7 15.59V9H5v10h10v-2H8.41z',
  arrowOut: 'M9 5v2h6.59L4 18.59 5.41 20 17 8.41V15h2V5z',
  phone: 'M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z',
  settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
};
const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[name]}"/></svg>`;

// ---------------------------------------------------------------- helpers
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const has = (p) => S.perms.includes(p);
const usd = (cents) => (cents == null ? '—' : `${cents < 0 ? '−' : ''}$${(Math.abs(cents) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const int = (n) => (n == null ? '—' : Number(n).toLocaleString());
const when = (ts) => (ts ? new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
function ago(ts) {
  if (!ts) return 'never';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
function shortTime(ts) {
  if (!ts) return '';
  const d = new Date(ts); const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (now - d < 6 * 86400e3) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const colorIdx = (seed) => { let h = 0; for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 7; };
const initials = (name) => String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?';
const avatar = (name, seed, size = '') => `<div class="avatar ${size} c${colorIdx(seed ?? name)}">${esc(initials(name))}</div>`;
const nftLink = (name) => `<a href="https://t.me/nft/${encodeURIComponent(name)}" target="_blank" rel="noopener">${esc(name)}</a>`;

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const res = await fetch(path, init);
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !path.startsWith('/api/auth/login')) { showAuth(); throw new Error(data.error || 'Please log in'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${isErr ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

/** Telegram-style dialog. Resolves to field values (or true) on OK, null on cancel. */
function dialog({ title, text = '', fields = [], ok = 'OK', danger = false, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    const root = $('#dialog-root');
    root.innerHTML = `<div class="dlg-back"><div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
      <form>${fields.map((f, i) => `<div class="field"><input id="dlg-${i}" name="${esc(f.name)}" type="${f.type || 'text'}" placeholder=" " ${f.required === false ? '' : 'required'} autocomplete="${f.autocomplete || 'off'}"><label for="dlg-${i}">${esc(f.label)}</label></div>`).join('')}
        <div class="actions">${cancel ? `<button type="button" class="btn flat" data-cancel>${esc(cancel)}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div></form></div></div>`;
    const close = (v) => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    $('[data-cancel]', root)?.addEventListener('click', () => close(null));
    $('.dlg-back', root).addEventListener('click', (e) => { if (e.target.classList.contains('dlg-back')) close(null); });
    $('form', root).addEventListener('submit', (e) => {
      e.preventDefault();
      close(fields.length ? Object.fromEntries(new FormData(e.target)) : true);
    });
    ($('input', root) || $('.btn.primary, .btn.danger', root)).focus();
  });
}
const confirmDlg = (title, text, ok = 'OK', danger = false) => dialog({ title, text, ok, danger });

/** Numbered pager. Calls onGo(newOffset, newLimit). */
function pagerHtml(total, offset, limit, sizes = [25, 50, 100]) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const cur = Math.floor(offset / limit);
  const nums = new Set([0, pages - 1, cur - 1, cur, cur + 1].filter((n) => n >= 0 && n < pages));
  if (cur <= 2) [1, 2, 3].forEach((n) => n < pages && nums.add(n));
  if (cur >= pages - 3) [pages - 2, pages - 3, pages - 4].forEach((n) => n >= 0 && nums.add(n));
  const sorted = [...nums].sort((a, b) => a - b);
  let btns = ''; let prev = -1;
  for (const n of sorted) {
    if (n - prev > 1) btns += '<span class="pg gap">…</span>';
    btns += `<button class="pg ${n === cur ? 'active' : ''}" data-pg="${n}" aria-label="Page ${n + 1}">${n + 1}</button>`;
    prev = n;
  }
  const from = total ? offset + 1 : 0; const to = Math.min(total, offset + limit);
  return `<div class="pager">
    <span class="muted small">${int(from)}–${int(to)} of ${int(total)}</span>
    <div class="pages">
      <button class="pg" data-pg="${cur - 1}" ${cur === 0 ? 'disabled' : ''} aria-label="Previous page">${icon('left', 'sm')}</button>
      ${btns}
      <button class="pg" data-pg="${cur + 1}" ${cur >= pages - 1 ? 'disabled' : ''} aria-label="Next page">${icon('right', 'sm')}</button>
    </div>
    <select data-pgsize aria-label="Rows per page">${sizes.map((s) => `<option value="${s}" ${s === limit ? 'selected' : ''}>${s} / page</option>`).join('')}</select>
  </div>`;
}
function bindPager(root, state, rerender) {
  $$('[data-pg]', root).forEach((b) => b.addEventListener('click', () => {
    state.offset = Number(b.dataset.pg) * state.limit;
    rerender();
    $('.view').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $('[data-pgsize]', root)?.addEventListener('change', (e) => { state.limit = Number(e.target.value); state.offset = 0; rerender(); });
}

const emptyState = (ic, text) => `<div class="empty">${icon(ic)}<div>${esc(text)}</div></div>`;
const banner = (kind, ic, html) => `<div class="banner ${kind}">${icon(ic)}<div>${html}</div></div>`;

// ----------------------------------------------------------------- theme
function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('theme', t);
  if (S.route === 'overview') render();
}

// ------------------------------------------------------------- auth view
function showAuth() {
  clearInterval(S.timer);
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
}
$('#auth-logo').innerHTML = icon('gift');
function setAuthTab(tab) {
  S.authTab = tab;
  $$('[data-auth-tab]').forEach((b) => b.classList.toggle('active', b.dataset.authTab === tab));
  $('#auth-submit').textContent = tab === 'login' ? 'Log in' : 'Create account';
  $('#auth-form [name=password]').autocomplete = tab === 'login' ? 'current-password' : 'new-password';
  $('#auth-msg').textContent = '';
}
$$('[data-auth-tab]').forEach((b) => b.addEventListener('click', () => setAuthTab(b.dataset.authTab)));
$('#auth-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const body = { username: f.get('username'), password: f.get('password') };
  const msg = $('#auth-msg');
  msg.className = 'msg';
  const btn = $('#auth-submit'); btn.disabled = true;
  try {
    if (S.authTab === 'signup') {
      const r = await api('/api/auth/signup', { method: 'POST', body });
      msg.className = 'msg ok';
      msg.textContent = r.message;
      if (!r.pending) setAuthTab('login');
      return;
    }
    await api('/api/auth/login', { method: 'POST', body });
    ev.target.reset();
    await boot();
  } catch (e) { msg.textContent = e.message; } finally { btn.disabled = false; }
});

// ----------------------------------------------------------------- shell
const ROUTES = [
  { id: 'overview', title: 'Overview', perm: 'dashboard.view', icon: 'chart', color: 'bg-blue' },
  { id: 'offers', title: 'Offers', perm: 'offers.view', icon: 'gift', color: 'bg-orange' },
  { id: 'targets', title: 'Username targets', perm: 'dashboard.view', icon: 'user', color: 'bg-pink' },
  { id: 'resale', title: 'Resale', perm: 'dashboard.view', icon: 'money', color: 'bg-red' },
  { id: 'stars', title: 'Stars', perm: 'dashboard.view', icon: 'star', color: 'bg-gold' },
  { id: 'accounts', title: 'Telegram accounts', perm: null, icon: 'phone', color: 'bg-green' },
  { id: 'collections', title: 'Collections', perm: 'dashboard.view', icon: 'grid', color: 'bg-violet' },
  { id: 'users', title: 'Users & permissions', perm: 'users.manage', icon: 'people', color: 'bg-teal' },
  { id: 'logs', title: 'Activity log', perm: 'logs.view', icon: 'list', color: 'bg-grey' },
];

function closeDrawer() { $('#app').classList.remove('drawer-open'); }
$('#menu-btn').innerHTML = icon('menu');
$('#menu-btn').addEventListener('click', () => $('#app').classList.add('drawer-open'));
$('#scrim').addEventListener('click', closeDrawer);

async function boot() {
  const me = await api('/api/auth/me');
  S.user = me.user; S.perms = me.user.permissions; S.permDefs = me.permissions; S.roles = me.roles;
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#me-avatar').className = `avatar lg c${colorIdx(S.user.username)}`;
  $('#me-avatar').textContent = initials(S.user.username);
  $('#me-name').textContent = S.user.username;
  $('#me-role').textContent = S.user.role;
  $('#nav').innerHTML = ROUTES.filter((r) => !r.perm || has(r.perm)).map((r) => `
    <a class="nav-item" href="#${r.id}" data-route="${r.id}"><span class="ico ${r.color}">${icon(r.icon)}</span>
      <span>${esc(r.title)}</span><span class="badge hidden" data-badge="${r.id}"></span></a>`).join('');
  $('#side-foot').innerHTML = `
    <a class="nav-item" href="#" id="btn-theme"><span class="ico">${icon('moon')}</span><span>Night mode</span>
      <input type="checkbox" class="switch" id="theme-switch" style="margin-left:auto" ${document.documentElement.dataset.theme === 'dark' ? 'checked' : ''} aria-label="Night mode"></a>
    <a class="nav-item" href="#" id="btn-password"><span class="ico">${icon('key')}</span><span>Change password</span></a>
    <a class="nav-item" href="#" id="btn-logout"><span class="ico">${icon('logout')}</span><span>Log out</span></a>`;
  $('#btn-theme').addEventListener('click', (e) => {
    e.preventDefault();
    const sw = $('#theme-switch');
    if (e.target !== sw) sw.checked = !sw.checked;
    setTheme(sw.checked ? 'dark' : 'light');
  });
  $('#btn-logout').addEventListener('click', run(async (e) => {
    e.preventDefault();
    if (!await confirmDlg('Log out', 'Are you sure you want to log out?', 'Log out', true)) return;
    await api('/api/auth/logout', { method: 'POST', body: {} });
    showAuth();
  }));
  $('#btn-password').addEventListener('click', run(async (e) => {
    e.preventDefault();
    const v = await dialog({ title: 'Change password', ok: 'Save', fields: [
      { name: 'current', label: 'Current password', type: 'password', autocomplete: 'current-password' },
      { name: 'next', label: 'New password (8+ characters)', type: 'password', autocomplete: 'new-password' }] });
    if (!v) return;
    await api('/api/auth/password', { method: 'POST', body: v });
    toast('Password changed');
  }));
  await loadAccounts();
  route();
}

async function loadAccounts() {
  const r = await api('/api/accounts');
  S.accounts = r.accounts; S.defaults = r.defaults; S.durations = r.durations;
  const sel = $('#scope-account');
  const cur = sel.value || 'all';
  sel.innerHTML = '<option value="all">All accounts</option>'
    + S.accounts.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join('');
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'all';
  // header subtitle + nav badges
  const running = S.accounts.filter((a) => a.engine.running).length;
  const sub = $('#page-sub');
  sub.textContent = S.accounts.length ? `${running} of ${S.accounts.length} engine${S.accounts.length === 1 ? '' : 's'} running` : 'no Telegram accounts yet';
  sub.className = `topbar-sub${running ? ' live' : ''}`;
  const pending = S.accounts.reduce((n, a) => n + (a.engine.budget.pendingCount || 0), 0);
  const prompts = S.accounts.filter((a) => a.telegram.prompt).length;
  setBadge('offers', pending); setBadge('accounts', prompts);
}
function setBadge(id, n) {
  const b = $(`[data-badge="${id}"]`);
  if (!b) return;
  b.textContent = n > 99 ? '99+' : n;
  b.classList.toggle('hidden', !n);
}

function scopedAccounts() {
  const v = $('#scope-account').value;
  return v === 'all' ? S.accounts : S.accounts.filter((a) => String(a.id) === v);
}

window.addEventListener('hashchange', route);
$('#scope-account').addEventListener('change', () => { S.offers.offset = 0; S.logs.offset = 0; render(); });
$('#scope-mode').addEventListener('change', () => render());

function route() {
  const id = (location.hash || '#overview').slice(1);
  const r = ROUTES.find((x) => x.id === id && (!x.perm || has(x.perm))) || ROUTES.find((x) => !x.perm || has(x.perm));
  S.route = r.id;
  $('#page-title').textContent = r.title;
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r.id));
  $('#scope-mode').classList.toggle('hidden', !['overview'].includes(r.id));
  $('#scope-account').classList.toggle('hidden', ['users', 'collections', 'stars', 'accounts', 'targets'].includes(r.id));
  closeDrawer();
  window.scrollTo(0, 0);
  render();
}

async function render() {
  clearInterval(S.timer);
  const view = $('#view');
  const fn = {
    overview: renderOverview, offers: renderOffers, targets: renderTargets, resale: renderResale, stars: renderStars,
    accounts: renderAccounts, collections: renderCollections, users: renderUsers, logs: renderLogs,
  }[S.route];
  try { await fn(view); } catch (e) { view.innerHTML = `<div class="card">${emptyState('warn', e.message)}</div>`; }
  const every = { overview: 8000, offers: 15000, targets: 10000, resale: 15000, logs: 10000, accounts: 4000 }[S.route];
  if (every) {
    S.timer = setInterval(async () => {
      // Never redraw while someone is typing or a dialog is open.
      const ae = document.activeElement;
      if ($('#dialog-root').children.length) return;
      if (ae && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ae.tagName) && view.contains(ae)) return;
      if (S.route === 'accounts' && !S.accounts.some((a) => a.telegram.state === 'starting' || a.telegram.prompt)) return;
      try { await fn(view, true); } catch { /* keep last view */ }
    }, every);
  }
}

// --------------------------------------------------------------- status
const OFFER_STATUS = {
  accepted: ['good', '✓', 'Accepted'],
  rejected: ['critical', '✕', 'Rejected'],
  expired: ['neutral', '◷', 'Expired'],
  pending: ['warning', '●', 'Pending'],
  sending: ['warning', '●', 'Sending'],
  failed: ['serious', '!', 'Failed'],
  dry_run: ['info', '◇', 'Dry run'],
};
const pill = (cls, ic, label) => `<span class="pill ${cls}" data-icon="${esc(ic)}">${esc(label)}</span>`;
const offerPill = (s) => pill(...(OFFER_STATUS[s] || ['neutral', '•', s]));
const TG_STATE = {
  ready: ['good', '✓', 'Connected'],
  stopped: ['neutral', '○', 'Disconnected'],
  starting: ['warning', '…', 'Connecting'],
  error: ['critical', '✕', 'Login error'],
};
const tgPill = (t) => (t.prompt ? pill('warning', '?', `Needs ${t.prompt.kind.replace('_', ' ')}`) : pill(...(TG_STATE[t.state] || ['neutral', '•', t.state])));
const ENGINE_STATUS = {
  waiting_stars: 'waiting for Stars', daily_limit: 'daily limit reached', flood_wait: 'rate limited by Telegram',
  price_too_low: 'price below Telegram minimum', waiting_telegram: 'Telegram offline', scanning: 'scanning gifts…',
  searching: 'searching for targets…', syncing: 'syncing collections…', sending: 'sending offer…', idle: 'running', starting: 'starting…',
  gifts_hidden: 'paused: Telegram hides gifts from this login',
};
const engineLine = (e) => (e.running ? ENGINE_STATUS[e.status] || 'running' : 'engine stopped');

// -------------------------------------------------------------- overview
async function renderOverview(view) {
  await loadAccounts();
  const scope = $('#scope-account').value;
  const mode = $('#scope-mode').value;
  const stats = await api(`/api/stats?account=${scope}&mode=${mode}`);
  const t = stats.totals;
  const rs = stats.resale || {}; // older servers have no resale totals: show dashes instead of failing the page
  const accs = scopedAccounts();
  const dailyLimit = accs.reduce((n, a) => n + (a.settings.dryRun === (mode === 'dry') ? a.settings.dailyLimit : 0), 0);

  const banners = [];
  if (!S.accounts.length) banners.push(banner('', 'info', `No Telegram account yet. <a href="#accounts">Add one</a> to start.`));
  const dry = accs.filter((a) => a.settings.dryRun);
  if (dry.length && mode === 'live') banners.push(banner('', 'info', `<b>Dry run</b> is on for ${dry.map((a) => esc(a.label)).join(', ')}: targets are logged but no offers are sent. Switch the header selector to <b>Dry run</b> to see the simulation.`));
  for (const a of accs) {
    const min = a.telegram.options?.gift_resale_star_count_min;
    if (min && a.settings.priceStars < min) banners.push(banner('danger', 'warn', `<b>${esc(a.label)}</b>: Telegram's minimum offer is <b>${min} Stars</b> but your price is ${a.settings.priceStars}. No offers can be sent.`));
    if (a.engine.cronStale) banners.push(banner('danger', 'clock', `<b>${esc(a.label)}</b>: the engine is on but the cron job has not run ${a.engine.lastRunAt ? 'since ' + esc(ago(a.engine.lastRunAt)) : 'yet'}. Check the cron job in cPanel (README → Cron mode on cPanel).`));
    if (a.engine.running && a.engine.status === 'waiting_stars') banners.push(banner('warn', 'star', `<b>${esc(a.label)}</b> is waiting for Stars: ${esc(a.engine.detail)}`));
  }

  const tiles = mode === 'dry' ? [
    ['send', 'bg-blue', 'Simulated offers', int(t.dryRun), 'would have been sent'],
    ['clock', 'bg-violet', 'Today', `${int(t.today)} / ${int(dailyLimit)}`, 'simulated today'],
    ['money', 'bg-green', 'Target value', usd(t.dryRunValueCents), 'combined value'],
  ] : [
    ['send', 'bg-blue', 'Offers sent', int(t.sent), `${int(t.failed)} failed`],
    ['clock', 'bg-violet', 'Today', `${int(t.today)} / ${int(dailyLimit)}`, 'sent / daily limit'],
    ['clock', 'bg-gold', 'Pending', int(t.pending), 'awaiting answer'],
    ['check', 'bg-green', 'Accepted', int(t.accepted), 'gifts bought'],
    ['close', 'bg-red', 'Rejected', int(t.rejected), 'declined'],
    ['clock', 'bg-grey', 'Expired', int(t.expired), 'no answer'],
    ['trend', 'bg-teal', 'Accept rate', t.acceptRate == null ? '—' : `${(t.acceptRate * 100).toFixed(1)}%`, 'of answered'],
    ['star', 'bg-orange', 'Stars spent', int(t.starsSpent), `≈ ${usd(t.costCents)}`],
    ['gift', 'bg-pink', 'Listed for sale', int(rs.listed), `${int(rs.waiting)} waiting to be listed`],
    ['check', 'bg-teal', 'Sold', int(rs.sold), `★ ${int(rs.revenueStars)} received after fees`],
    ['money', 'bg-green', 'Profit', usd(rs.profitCents), `★ ${int(rs.profitStars)}, sold gifts only`, rs.profitCents < 0 ? 'hero neg' : 'hero'],
  ];

  view.innerHTML = `
    ${banners.join('')}
    <div class="tiles">${tiles.map(([ic, bg, l, v, s, cls = '']) => `<div class="tile ${cls}"><div class="t-ico ${bg}">${icon(ic)}</div>
      <div class="grow"><div class="label">${esc(l)}</div><div class="value">${v}</div><div class="sub">${esc(s)}</div></div></div>`).join('')}</div>
    <div class="card chart-card" id="chart-card"></div>
    <div class="section-title" style="margin:20px 4px 10px">Engines</div>
    <div class="cards">${accs.map(engineCard).join('') || `<div class="card">${emptyState('phone', 'No accounts in scope.')}</div>`}</div>`;
  drawChart($('#chart-card'), stats, mode);
  bindEngineButtons(view);
}

function engineCard(a) {
  const e = a.engine; const b = e.budget; const s = a.settings;
  const canCtl = a.access.control && has('engine.control');
  const pct = s.dailyLimit ? Math.min(100, (e.sentToday / s.dailyLimit) * 100) : 0;
  return `<div class="card">
    <div class="profile">${avatar(a.tg_name || a.label, a.id, 'lg')}
      <div class="grow"><div class="row" style="gap:8px"><b>${esc(a.label)}</b>${s.dryRun ? pill('info', '◇', 'Dry run') : pill('serious', '●', 'Live')}</div>
        <div class="status ${e.running ? 'on' : ''}">${esc(engineLine(e))}</div></div>
      ${canCtl && a.auth_state === 'authorized' ? (e.running
        ? `<button class="icon-btn" data-engine="stop" data-id="${a.id}" title="Stop engine" aria-label="Stop engine">${icon('stop')}</button>`
        : `<button class="icon-btn" data-engine="start" data-id="${a.id}" title="Start engine" aria-label="Start engine" style="color:var(--accent)">${icon('play')}</button>`) : ''}
    </div>
    ${e.running && e.detail ? `<div class="hint" style="margin:-4px 0 10px">${esc(e.detail)}</div>` : ''}
    <dl class="kv">
      <dt>Telegram</dt><dd>${tgPill(a.telegram)}</dd>
      <dt>Star balance</dt><dd><span class="star-ico">★</span> ${int(b.balance)}</dd>
      <dt>Reserved</dt><dd>${int(b.reserved)} for ${int(b.pendingCount)} pending</dd>
      <dt>Can afford</dt><dd>${int(b.offersAffordable)} offer(s) × ${s.priceStars}</dd>
      <dt>Targets queued</dt><dd>${int(e.queue)} · ${e.discovery === 'catalog' ? `${int(e.scanCollections)} collections` : `<a href="#targets">${int(e.targetsPending)} usernames left</a>`}</dd>
      <dt>Next offer</dt><dd>${e.nextSendAt ? when(e.nextSendAt) : '—'}</dd>
      ${e.mode === 'cron' ? `<dt>Last cron run</dt><dd class="${e.cronStale ? 'neg' : ''}">${esc(ago(e.lastRunAt))}</dd>` : ''}
    </dl>
    <div class="row small muted" style="justify-content:space-between"><span>Today</span><span>${int(e.sentToday)} / ${int(s.dailyLimit)}</span></div>
    <div class="meter"><i style="width:${pct}%"></i></div>
    ${a.auth_state !== 'authorized' ? '<div class="row" style="margin-top:12px"><a class="btn primary small" href="#accounts">Connect Telegram</a></div>' : ''}
  </div>`;
}

function bindEngineButtons(root) {
  $$('[data-engine]', root).forEach((btn) => btn.addEventListener('click', run(async () => {
    const a = S.accounts.find((x) => String(x.id) === btn.dataset.id);
    if (btn.dataset.engine === 'start' && !a.settings.dryRun
      && !await confirmDlg('Start live engine?', `"${a.label}" will send REAL offers of ${a.settings.priceStars} Stars to gift owners.`, 'Start', true)) return;
    await api(`/api/accounts/${btn.dataset.id}/engine`, { method: 'POST', body: { action: btn.dataset.engine } });
    toast(btn.dataset.engine === 'start' ? 'Engine started' : 'Engine stopped');
    render();
  })));
}

// ----------------------------------------------------------------- chart
function drawChart(el, stats, mode) {
  const series = mode === 'dry'
    ? [{ key: 'dry_run', label: 'Simulated offers', color: 'var(--series-1)' }]
    : [
      { key: 'accepted', label: 'Accepted', color: 'var(--series-1)' },
      { key: 'rejected', label: 'Rejected', color: 'var(--series-2)' },
      { key: 'expired', label: 'Expired', color: 'var(--series-3)' },
      { key: 'pending', label: 'Pending', color: 'var(--series-4)' },
    ];
  const days = [];
  for (let i = stats.days - 1; i >= 0; i--) {
    const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i);
    days.push({ key: d.toLocaleDateString('en-CA'), label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), v: {} });
  }
  for (const r of stats.series) {
    const d = days.find((x) => x.key === r.day);
    if (!d) continue;
    const k = r.status === 'sending' ? 'pending' : r.status;
    d.v[k] = (d.v[k] || 0) + r.n;
  }
  days.forEach((d) => { d.total = series.reduce((n, s) => n + (d.v[s.key] || 0), 0); });
  const max = Math.max(4, ...days.map((d) => d.total));
  const niceMax = Math.ceil(max / 4) * 4;

  el.innerHTML = `<div class="section-title">Offers per day, last ${stats.days} days${mode === 'dry' ? ' (dry run)' : ''}</div>
    ${series.length > 1 ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>` : ''}
    <svg class="chart" role="img" aria-label="Offers per day"></svg>
    <div class="tooltip hidden"></div>
    <details><summary>Show as table</summary>
      <div class="table-wrap"><table><thead><tr><th>Day</th>${series.map((s) => `<th class="num">${esc(s.label)}</th>`).join('')}<th class="num">Total</th></tr></thead>
      <tbody>${days.slice().reverse().map((d) => `<tr><td>${esc(d.label)}</td>${series.map((s) => `<td class="num">${d.v[s.key] || 0}</td>`).join('')}<td class="num">${d.total}</td></tr>`).join('')}</tbody></table></div>
    </details>`;

  const svg = $('svg', el);
  const W = Math.max(280, svg.clientWidth || el.clientWidth - 32);
  const H = 230; const padL = 30; const padR = 6; const padT = 8; const padB = 24;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const plotH = H - padT - padB;
  const step = (W - padL - padR) / days.length;
  const bw = Math.min(26, step * 0.62);
  const y = (v) => padT + plotH - (v / niceMax) * plotH;
  let out = '';
  for (let i = 0; i <= 4; i++) {
    const v = (niceMax / 4) * i;
    out += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  const labelEvery = step < 40 ? Math.ceil(40 / step) : 1;
  days.forEach((d, i) => {
    const x = padL + i * step + (step - bw) / 2;
    let base = 0; let segs = '';
    const present = series.filter((s) => d.v[s.key]);
    present.forEach((s, j) => {
      const v = d.v[s.key];
      const gap = j > 0 ? 2 : 0; // 2px surface gap between stacked segments
      const top = y(base + v); const bottom = y(base) - gap;
      const hgt = Math.max(0, bottom - top);
      if (j === present.length - 1) {
        const r = Math.min(4, hgt, bw / 2);
        segs += `<path class="seg" fill="${s.color}" d="M${x},${bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${bottom} Z"/>`;
      } else {
        segs += `<rect class="seg" fill="${s.color}" x="${x}" y="${top}" width="${bw}" height="${hgt}"/>`;
      }
      base += v;
    });
    out += `<g class="col" data-i="${i}">${segs}<rect class="hit" x="${padL + i * step}" y="${padT}" width="${step}" height="${plotH}"/></g>`;
    if ((days.length - 1 - i) % labelEvery === 0) out += `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>`;
  });
  svg.innerHTML = out;

  const tip = $('.tooltip', el);
  $$('.col', svg).forEach((g) => {
    const show = (ev) => {
      const d = days[Number(g.dataset.i)];
      tip.innerHTML = `<b>${esc(d.label)}</b>${series.map((s) => `<div class="t-row"><span><i style="background:${s.color}"></i>${esc(s.label)}</span><span>${d.v[s.key] || 0}</span></div>`).join('')}
        ${series.length > 1 ? `<div class="t-row"><span>Total</span><b>${d.total}</b></div>` : ''}`;
      tip.classList.remove('hidden');
      const box = el.getBoundingClientRect();
      const px = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const py = ev.touches ? ev.touches[0].clientY : ev.clientY;
      let left = px - box.left + 14;
      if (left + 170 > box.width) left = px - box.left - 180;
      tip.style.left = `${Math.max(4, left)}px`;
      tip.style.top = `${py - box.top + 10}px`;
    };
    g.addEventListener('mousemove', show);
    g.addEventListener('touchstart', show, { passive: true });
    g.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  });
}

// ---------------------------------------------------------------- offers
async function renderOffers(view, isRefresh) {
  const o = S.offers;
  const scope = $('#scope-account').value;
  const [r, st] = await Promise.all([
    api(`/api/offers?account=${scope}&status=${o.status}&q=${encodeURIComponent(o.q)}&limit=${o.limit}&offset=${o.offset}`),
    api(`/api/stats?account=${scope}&mode=live`),
  ]);
  if (r.total && o.offset >= r.total) { o.offset = Math.max(0, (Math.ceil(r.total / o.limit) - 1) * o.limit); return renderOffers(view, isRefresh); }
  const t = st.totals;
  const counts = { all: null, pending: t.pending, accepted: t.accepted, rejected: t.rejected, expired: t.expired, failed: t.failed, dry_run: null };
  const controllable = new Set(S.accounts.filter((a) => a.access?.control).map((a) => a.id));
  const canResend = (x) => x.status === 'failed' && !x.dry_run && has('engine.control') && controllable.has(x.account_id);
  const rows = r.offers.map((x) => {
    const val = x.value_cents_accept ?? x.value_cents_offer;
    const cost = Math.round(x.price_stars * x.star_usd_rate * 100);
    const profit = x.status === 'accepted' ? val - cost : null;
    const timing = x.resolved_at ? `answered ${when(x.resolved_at)}` : x.expires_at && ['pending', 'sending'].includes(x.status) ? `expires ${when(x.expires_at)}` : '';
    return `<div class="li">
      ${avatar(x.owner_name || String(x.owner_tg_id), x.owner_tg_id)}
      <div class="li-main">
        <div class="li-title"><span class="tt">${esc(x.owner_name || `User ${x.owner_tg_id}`)}</span></div>
        <div class="li-sub">${nftLink(x.gift_name)} · worth ${usd(x.value_cents_offer)} · <span class="star-ico">★</span>${int(x.price_stars)}${S.accounts.length > 1 ? ` · ${esc(x.account_label)}` : ''}</div>
        ${x.error ? `<div class="li-sub neg">${esc(x.error)}</div>` : timing ? `<div class="li-sub small">${esc(timing)}</div>` : ''}
      </div>
      <div class="li-cols">
        <div class="li-col opt"><div class="k">Cost</div><div class="v">${usd(cost)}</div></div>
        <div class="li-col opt"><div class="k">Value bought</div><div class="v">${x.status === 'accepted' ? usd(val) : '—'}</div></div>
        <div class="li-col"><div class="k">Est. profit</div><div class="v ${profit > 0 ? 'pos' : profit < 0 ? 'neg' : ''}">${profit == null ? '—' : usd(profit)}</div></div>
      </div>
      <div class="li-side"><span class="li-time">${esc(shortTime(x.sent_at))}</span>${offerPill(x.status)}${canResend(x) ? `<button class="btn small" data-resend="${x.id}" title="Check the gift again and send the same offer">Resend</button>` : ''}${profit != null ? `<span class="m-only small ${profit >= 0 ? 'pos' : 'neg'}">${profit >= 0 ? '+' : ''}${usd(profit)}</span>` : ''}</div>
    </div>`;
  }).join('');
  const body = `<div class="list">${rows || emptyState('gift', o.q || o.status !== 'all' ? 'No offers match this filter.' : 'No offers yet. Start an engine to begin.')}</div>
    ${r.total ? pagerHtml(r.total, o.offset, o.limit) : ''}`;
  const bindBody = () => {
    bindPager($('#offers-body'), o, () => renderOffers(view, true));
    $$('[data-resend]', $('#offers-body')).forEach((b) => b.addEventListener('click', run(async () => {
      b.disabled = true; b.textContent = 'Sending…';
      try {
        await api(`/api/offers/${b.dataset.resend}/resend`, { method: 'POST', body: {} });
        toast('Offer sent again');
      } finally { renderOffers(view, true); }
    })));
  };
  if (isRefresh && $('#offers-body')) { $('#offers-body').innerHTML = body; bindBody(); return; }
  view.innerHTML = `<div class="card flush">
    <div style="padding:12px 16px 0">
      <div class="tabs" role="tablist">${Object.keys(counts).map((s) => `<button class="tab ${s === o.status ? 'active' : ''}" data-status="${s}" role="tab">${s === 'all' ? 'All' : OFFER_STATUS[s][2]}${counts[s] ? `<span class="count">${int(counts[s])}</span>` : ''}</button>`).join('')}</div>
      <div class="row" style="margin-bottom:8px"><div class="search">${icon('search', 'sm')}<input id="of-q" placeholder="Search gift or owner" value="${esc(o.q)}" aria-label="Search offers"></div></div>
    </div>
    <div id="offers-body">${body}</div></div>`;
  $$('[data-status]', view).forEach((b) => b.addEventListener('click', () => { o.status = b.dataset.status; o.offset = 0; renderOffers(view); }));
  let deb;
  $('#of-q').addEventListener('input', (e) => { clearTimeout(deb); deb = setTimeout(() => { o.q = e.target.value; o.offset = 0; renderOffers(view, true); }, 300); });
  bindBody();
}

// ------------------------------------------------------- username targets
/** Same rules as the server: one per line or comma separated, @ optional, t.me links allowed. */
const USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/i;
function parseUsernames(text) {
  const seen = new Set(); let invalid = 0; let duplicates = 0; const invalidSamples = [];
  for (let raw of String(text || '').split(/[\s,;]+/)) {
    raw = raw.trim().replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '').replace(/^@+/, '').replace(/[/?#].*$/, '');
    if (!raw) continue;
    if (!USERNAME_RE.test(raw)) { invalid++; if (invalidSamples.length < 3) invalidSamples.push(raw); continue; }
    const u = raw.toLowerCase();
    if (seen.has(u)) duplicates++; else seen.add(u);
  }
  return { count: seen.size, invalid, duplicates, valid: [...seen], invalidSamples };
}

const TARGET_STATUS = {
  valid: ['good', '✓', 'Valid'], // tab only: confirmed on Telegram to be a real person
  pending: ['neutral', '○', 'Not checked'],
  gifts: ['good', '✓', 'Has gifts'],
  no_gifts: ['neutral', '–', 'No gifts'],
  not_found: ['critical', '✕', 'Not found'],
  not_user: ['neutral', '•', 'Not a person'],
  error: ['serious', '!', 'Error'],
};

function durationText(sec) {
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} days`;
}

async function renderTargets(view, isRefresh) {
  await loadAccounts();
  const T = S.targets;
  if (!S.accounts.length) {
    view.innerHTML = `<div class="card">${emptyState('user', 'Add a Telegram account first.')}<div class="row" style="justify-content:center"><a class="btn primary" href="#accounts">Telegram accounts</a></div></div>`;
    return;
  }
  if (!S.accounts.some((a) => a.id === T.accountId)) { T.accountId = S.accounts[0].id; T.offset = 0; }
  const a = S.accounts.find((x) => x.id === T.accountId);
  const r = await api(`/api/accounts/${a.id}/targets?status=${T.status}&q=${encodeURIComponent(T.q)}&limit=${T.limit}&offset=${T.offset}`);
  if (r.total && T.offset >= r.total) { T.offset = Math.max(0, (Math.ceil(r.total / T.limit) - 1) * T.limit); return renderTargets(view, isRefresh); }
  const c = r.counts;
  S.targetsCounts = c; // read by toolbar buttons, which outlive the 10 s refreshes
  S.targetsCheck = r.check;
  const manage = a.access.control && has('targets.manage');
  const checked = c.all - c.pending;
  const e = a.engine;

  const banners = [];
  if (a.settings.discovery !== 'targets') banners.push(banner('warn', 'warn', `<b>${esc(a.label)}</b> looks for gifts in the random catalog, not in these usernames.${a.settings.saveCatalogOwners ? ' The gift owners it sees are saved here, marked "from catalog".' : ''} To check these usernames' profiles, set <b>Find targets by</b> to <i>Username targets</i> in its <a href="#accounts">settings</a>.`));
  if (e.running && e.status === 'gifts_hidden') banners.push(banner('danger', 'warn', esc(e.detail)));
  else if (!e.running && c.pending) banners.push(banner('', 'info', `The engine is stopped. Start it on the <a href="#overview">Overview</a> to check usernames${a.settings.dryRun ? ' (dry run: targets are logged, no offers sent)' : ''}.`));
  if (e.running && e.status === 'flood_wait') banners.push(banner('warn', 'clock', `Telegram limits how many usernames an account can look up. Checks continue automatically: ${esc(e.detail)}`));
  const ck = r.check;
  if (ck && ck.status !== 'idle') {
    const deleted = ck.notFound + ck.notUser;
    const left = Math.max(0, ck.total - ck.checked);
    const eta = ck.running && ck.perMin && left ? ` · ≈ ${durationText((left / ck.perMin) * 60)} left` : '';
    const stats = `${int(ck.checked)} of ${int(ck.total)} checked${ck.perMin ? ` · ${int(ck.perMin)}/min` : ''}${eta}${ck.workers ? ` · ${int(ck.workers)} at a time` : ''}<br>`
      + `<b>${int(ck.gifts)}</b> with upgraded gifts (<b>${int(ck.matched)}</b> matching the filters) · ${int(ck.noGifts)} without gifts · <b>${int(deleted)}</b> deleted (${int(ck.notFound)} not found, ${int(ck.notUser)} not a person)${ck.errors ? ` · ${int(ck.errors)} errors` : ''}${ck.cleared ? ` · ${int(ck.cleared)} known-invalid removed at start` : ''}`
      + (ck.giftsHidden ? `<br><b>Telegram shows this login no gifts on the canary profile</b>, so only usernames were checked (${int(ck.exist)} exist). Check again once gifts are visible.` : '');
    if (ck.running) banners.push(banner(ck.status === 'flood_wait' ? 'warn' : '', ck.status === 'flood_wait' ? 'clock' : 'refresh', `<b>Checking usernames on Telegram</b>: ${stats}<br><span class="small">${esc(ck.detail)}</span> ${manage ? `<button class="btn small" data-check-stop ${ck.stopping ? 'disabled' : ''}>Stop</button>` : ''}`));
    else banners.push(banner(ck.status === 'error' ? 'danger' : '', ck.status === 'error' ? 'warn' : 'check', `<b>Telegram check ${ck.status === 'done' ? 'finished' : ck.status === 'stopped' ? 'stopped' : 'failed'}</b>: ${stats}${ck.status === 'error' ? `<br>${esc(ck.detail)}` : ''}`));
  }

  // Seconds per username: the running Telegram check's measured pace, else the engine's.
  const perCheck = ck?.running && ck.perMin ? 60 / ck.perMin : Math.max(1, Number(a.settings.scanDelaySec) || 8) * 1.1;
  const head = `
    ${S.accounts.length > 1 ? `<div class="row" style="margin-bottom:12px"><select id="tg-acc" aria-label="Telegram account">${S.accounts.map((x) => `<option value="${x.id}" ${x.id === a.id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>` : ''}
    ${banners.join('')}
    <div class="tiles">${[
      ['user', 'bg-blue', 'Usernames', int(c.all), 'in the list'],
      ['check', 'bg-violet', 'Checked', int(checked), c.all ? `${((checked / c.all) * 100).toFixed(1)}% done` : 'nothing yet'],
      ['clock', 'bg-grey', 'Left to check', int(c.pending), c.pending ? `≈ ${durationText(c.pending * perCheck)} at the current pace` : 'all done'],
      ['gift', 'bg-pink', 'With upgraded gifts', int(c.gifts), `${int(r.upgradedFound)} gifts seen`],
      ['trend', 'bg-teal', 'Gifts matching filters', int(r.eligibleFound), `worth ≥ $${esc(a.settings.minValueUsd)}, not for sale`],
      ['send', 'bg-orange', 'Offers sent', int(r.offersSent), 'to these users'],
    ].map(([ic, bg, l, v, s]) => `<div class="tile"><div class="t-ico ${bg}">${icon(ic)}</div>
      <div class="grow"><div class="label">${esc(l)}</div><div class="value">${v}</div><div class="sub">${esc(s)}</div></div></div>`).join('')}</div>`;

  const tabs = ['all', 'valid', 'pending', 'gifts', 'no_gifts', 'not_found', 'not_user', 'error'].map((s) => `<button class="tab ${s === T.status ? 'active' : ''}" data-tstatus="${s}" role="tab">${s === 'all' ? 'All' : TARGET_STATUS[s][2]}${c[s] ? `<span class="count">${int(c[s])}</span>` : ''}</button>`).join('');

  const rows = r.targets.map((t) => `<div class="li">
      ${avatar(t.name || t.username, t.username)}
      <div class="li-main">
        <div class="li-title"><span class="tt">${esc(t.name || `@${t.username}`)}</span></div>
        <div class="li-sub"><a href="https://t.me/${encodeURIComponent(t.username)}" target="_blank" rel="noopener">@${esc(t.username)}</a>${t.status === 'pending' && t.tg_user_id ? ' · <span class="pos">✓ exists on Telegram</span>' : ''}${t.status === 'gifts' ? ` · ${int(t.upgraded)} upgraded · ${int(t.eligible)} match` : ''}${t.source && t.source !== 'import' ? ` · from ${esc(t.source)}` : ''}</div>
        ${t.error ? `<div class="li-sub small ${t.status === 'error' ? 'neg' : ''}">${esc(t.error)}</div>` : ''}
      </div>
      <div class="li-cols">
        <div class="li-col opt"><div class="k">Upgraded</div><div class="v">${t.upgraded == null ? '—' : int(t.upgraded)}</div></div>
        <div class="li-col opt"><div class="k">Match</div><div class="v">${t.eligible == null ? '—' : int(t.eligible)}</div></div>
        <div class="li-col"><div class="k">Offers</div><div class="v">${int(t.offers)}</div></div>
      </div>
      <div class="li-side"><span class="li-time">${t.checked_at ? esc(shortTime(t.checked_at)) : ''}</span>${pill(...(TARGET_STATUS[t.status] || ['neutral', '•', t.status]))}</div>
    </div>`).join('');
  const body = `<div class="list">${rows || emptyState('user', T.q || T.status !== 'all' ? 'No usernames match this filter.' : 'No usernames yet. Import a list above.')}</div>
    ${r.total ? pagerHtml(r.total, T.offset, T.limit, [50, 100, 200]) : ''}`;

  if (isRefresh && $('#targets-body')) {
    $('#tg-head').innerHTML = head; $('#tg-tabs').innerHTML = tabs; $('#targets-body').innerHTML = body;
    bindTargets(view);
    return;
  }

  view.innerHTML = `<div id="tg-head">${head}</div>
    ${manage ? `<div class="card">
      <div class="section-title">Import usernames</div>
      <p class="hint" style="margin:0 0 10px">One per line or separated by commas, with or without <b>@</b>. t.me links work too. Usernames already in the list are skipped, and each username is checked only once, even after a restart.</p>
      <textarea id="tg-text" rows="5" style="width:100%;resize:vertical" placeholder="@username1&#10;username2, username3" aria-label="Usernames"></textarea>
      <div class="row" style="margin-top:10px">
        <label class="btn" style="cursor:pointer">${icon('plus', 'sm')} Choose .txt file<input type="file" id="tg-file" accept=".txt,.csv,text/plain" hidden></label>
        <span class="muted small grow" id="tg-count">No usernames entered</span>
        <button class="btn" id="tg-clean" disabled title="Remove badly formatted entries and duplicates from the box">${icon('check', 'sm')} Clean up</button>
        <button class="btn primary" id="tg-import" disabled>Import</button>
      </div>
      <div class="section-title" style="margin-top:16px">Get usernames from a public group</div>
      <p class="hint" style="margin:0 0 10px">Saves usernames from a public group to the list below, marked with the group they came from. <b>Member list</b> reads the group's members (only if the group shows them). <b>People who chat</b> reads the group's recent messages and takes the usernames of the people who wrote them, which works when members are hidden. <b>Auto</b> uses the member list when it is visible, otherwise the messages. For a channel, the comments in its discussion group are read. Bots, deleted accounts and people without a username are left out.</p>
      <div class="row">
        <div class="search grow">${icon('user', 'sm')}<input id="tg-group" placeholder="t.me/groupname or @groupname" aria-label="Public group link or username"></div>
        <select id="tg-group-mode" aria-label="How to find people">${[['auto', 'Auto'], ['members', 'Member list'], ['messages', 'People who chat']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
        <select id="tg-group-max" aria-label="How many members or messages to read">${[[1000, 'Read up to 1,000'], [2000, 'Read up to 2,000'], [5000, 'Read up to 5,000'], [10000, 'Read up to 10,000']].map(([v, l]) => `<option value="${v}" ${v === 2000 ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn" id="tg-group-go">${icon('search', 'sm')} Get usernames</button>
      </div>
      <p class="hint" style="margin:10px 0 0">If every username comes back with <b>No gifts</b>, Telegram may still be hiding gifts from this login: new logins get a hold of about 7 days. Set a <b>Canary username</b> in the account settings so checks pause on their own, then use <b>Check "No gifts" again</b>.</p>
    </div>` : ''}
    <div class="card flush">
      <div style="padding:12px 16px 0">
        <div class="tabs" role="tablist" id="tg-tabs">${tabs}</div>
        <div class="row" style="margin-bottom:8px">
          <div class="search">${icon('search', 'sm')}<input id="tg-q" placeholder="Search username or name" value="${esc(T.q)}" aria-label="Search usernames"></div>
          ${manage ? `<button class="btn small" data-requeue="no_gifts">${icon('refresh', 'sm')} Check "No gifts" again</button>
            <button class="btn small" data-requeue="error">${icon('refresh', 'sm')} Retry errors</button>
            <button class="btn small primary" id="tg-check" title="Check every unchecked username on Telegram, several at a time: read the gifts on each profile, and delete the ones that do not exist or are not a person">${icon('search', 'sm')} Check on Telegram</button>
            <button class="btn small" id="tg-remove-invalid" title="Delete usernames Telegram reported as not found, or as a bot, channel or group">Remove invalid</button>
            <a class="btn small" id="tg-export" href="#" download>Export .txt</a>
            <button class="btn danger small" id="tg-remove">Remove this tab's usernames</button>` : ''}
        </div>
      </div>
      <div id="targets-body">${body}</div>
    </div>`;

  // Import: text box or .txt file (large files are kept in memory, not shown in the box).
  let importText = '';
  const showCount = () => {
    const p = parseUsernames(importText);
    $('#tg-count').textContent = p.count
      ? `${int(p.count)} username${p.count === 1 ? '' : 's'} found${p.duplicates ? ` · ${int(p.duplicates)} duplicates` : ''}${p.invalid ? ` · ${int(p.invalid)} invalid` : ''}`
      : (p.invalid ? `${int(p.invalid)} invalid entries, no usernames` : 'No usernames entered');
    $('#tg-import').disabled = !p.count;
    $('#tg-clean').disabled = !(p.invalid || p.duplicates || (p.count && importText.trim() !== p.valid.join('\n')));
  };
  const setBox = (text, label) => {
    importText = text;
    const box = $('#tg-text');
    if (text.length <= 300000) { box.value = text; box.placeholder = '@username1\nusername2, username3'; }
    else { box.value = ''; box.placeholder = label; }
    showCount();
  };
  $('#tg-clean')?.addEventListener('click', () => {
    const p = parseUsernames(importText);
    setBox(p.valid.join('\n'), `${int(p.count)} usernames loaded`);
    const removed = [p.invalid && `${int(p.invalid)} invalid${p.invalidSamples.length ? ` (e.g. ${p.invalidSamples.map((s) => `"${s}"`).join(', ')})` : ''}`, p.duplicates && `${int(p.duplicates)} duplicates`].filter(Boolean).join(' and ');
    toast(removed ? `Removed ${removed}. ${int(p.count)} valid usernames left.` : `All ${int(p.count)} usernames are valid.`);
  });
  $('#tg-text')?.addEventListener('input', (ev) => { importText = ev.target.value; showCount(); });
  $('#tg-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    importText = await file.text();
    const box = $('#tg-text');
    if (importText.length <= 300000) box.value = importText;
    else { box.value = ''; box.placeholder = `${file.name} loaded (${(file.size / 1048576).toFixed(1)} MB)`; }
    showCount();
    ev.target.value = '';
  });
  $('#tg-group-go')?.addEventListener('click', run(async () => {
    const group = $('#tg-group').value.trim();
    if (!group) { toast('Enter a public group link or @username', true); return; }
    const btn = $('#tg-group-go');
    btn.disabled = true; btn.textContent = 'Reading the group… (can take a minute)';
    try {
      const res = await api(`/api/accounts/${a.id}/targets/from-group`, { method: 'POST', body: { group, mode: $('#tg-group-mode').value, limit: Number($('#tg-group-max').value) } });
      const skipped = [res.bots && `${int(res.bots)} bots or deleted`, res.noUsername && `${int(res.noUsername)} without a username`].filter(Boolean).join(', ');
      const what = res.mode === 'members' ? `read ${int(res.read)} of ${int(res.memberCount)} members` : `read ${int(res.read)} messages from ${int(res.people)} people`;
      toast(`${res.title}: ${what}. Saved ${int(res.added)} new username${res.added === 1 ? '' : 's'}${res.already ? `, ${int(res.already)} already in the list` : ''}${skipped ? ` (${skipped} skipped)` : ''}.`);
      $('#tg-group').value = '';
      renderTargets(view, true);
    } finally {
      if ($('#tg-group-go')) { btn.disabled = false; btn.innerHTML = `${icon('search', 'sm')} Get usernames`; }
    }
  }));
  $('#tg-group')?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') $('#tg-group-go').click(); });
  $('#tg-import')?.addEventListener('click', run(async () => {
    $('#tg-import').disabled = true;
    try {
      const res = await api(`/api/accounts/${a.id}/targets/import`, { method: 'POST', body: { text: importText } });
      toast(`Added ${int(res.added)} new username${res.added === 1 ? '' : 's'}${res.already ? `, ${int(res.already)} already in the list` : ''}${res.invalid ? `, ${int(res.invalid)} invalid skipped` : ''}`);
      importText = '';
      renderTargets(view);
    } finally { if ($('#tg-import')) $('#tg-import').disabled = false; }
  }));
  let deb;
  $('#tg-q').addEventListener('input', (ev) => { clearTimeout(deb); deb = setTimeout(() => { T.q = ev.target.value; T.offset = 0; renderTargets(view, true); }, 300); });
  $$('[data-requeue]', view).forEach((b) => b.addEventListener('click', run(async () => {
    const res = await api(`/api/accounts/${a.id}/targets/requeue`, { method: 'POST', body: { status: b.dataset.requeue } });
    toast(`${int(res.requeued)} username(s) will be checked again`);
    renderTargets(view, true);
  })));
  $('#tg-check')?.addEventListener('click', run(async () => {
    if (S.targetsCheck?.running) { toast('A Telegram check is already running'); return; }
    if (!await confirmDlg('Check usernames on Telegram', `Check every unchecked username on Telegram, ${int(a.settings.checkWorkers || 6)} at a time (change it with Check speed in the account settings). For each person the gifts on their profile are read: gifts that match your filters become offer targets. Usernames that do not exist, and bots, channels, groups and deleted accounts, are deleted from the list. Usernames with a known Telegram id are checked fastest; Telegram limits how many new usernames can be looked up, and the check waits out those limits on its own.`, 'Start check')) return;
    await api(`/api/accounts/${a.id}/targets/check`, { method: 'POST', body: { action: 'start' } });
    toast('Telegram check started');
    renderTargets(view, true);
  }));
  $('#tg-remove-invalid')?.addEventListener('click', run(async () => {
    const n = (S.targetsCounts?.not_found || 0) + (S.targetsCounts?.not_user || 0);
    if (!n) { toast('No invalid usernames yet. The engine marks them as it checks each username.'); return; }
    if (!await confirmDlg('Remove invalid usernames', `Remove ${int(n)} username(s) that Telegram reported as not found, or as a bot, channel, group or deleted account?`, 'Remove', true)) return;
    const res = await api(`/api/accounts/${a.id}/targets`, { method: 'DELETE', body: { status: 'invalid' } });
    toast(`Removed ${int(res.removed)} invalid username(s)`);
    renderTargets(view);
  }));
  $('#tg-remove')?.addEventListener('click', run(async () => {
    const label = T.status === 'all' ? 'all usernames' : `the usernames marked "${TARGET_STATUS[T.status][2]}"`;
    if (!await confirmDlg('Remove usernames', `Remove ${label} from the list? Their check results are forgotten.`, 'Remove', true)) return;
    const res = await api(`/api/accounts/${a.id}/targets`, { method: 'DELETE', body: { status: T.status } });
    toast(`Removed ${int(res.removed)} username(s)`);
    renderTargets(view);
  }));
  bindTargets(view);
}

function bindTargets(view) {
  const T = S.targets;
  $('#tg-acc')?.addEventListener('change', (ev) => { T.accountId = Number(ev.target.value); T.offset = 0; renderTargets(view); });
  $$('[data-tstatus]', view).forEach((b) => b.addEventListener('click', () => { T.status = b.dataset.tstatus; T.offset = 0; renderTargets(view, true); }));
  const exp = $('#tg-export'); // follows the current tab; bindTargets runs after every refresh
  if (exp) exp.href = `/api/accounts/${T.accountId}/targets/export?status=${encodeURIComponent(T.status)}`;
  bindPager($('#targets-body'), T, () => renderTargets(view, true));
  $('[data-check-stop]', view)?.addEventListener('click', run(async () => {
    await api(`/api/accounts/${T.accountId}/targets/check`, { method: 'POST', body: { action: 'stop' } });
    toast('Stopping the Telegram check');
    renderTargets(view, true);
  }));
}

// ----------------------------------------------------------------- resale
const HOLD_STATUS = {
  waiting: ['warning', '◷', 'Waiting'],
  listed: ['info', '◇', 'Listed'],
  sold: ['good', '✓', 'Sold'],
  kept: ['neutral', '•', 'Kept'],
  gone: ['neutral', '○', 'Gone'],
  failed: ['serious', '!', 'Failed'],
};
const stars = (n) => (n == null ? '—' : `<span class="star-ico">★</span> ${int(n)}`);

async function renderResale(view, isRefresh) {
  await loadAccounts();
  const R = S.resale;
  const scope = $('#scope-account').value;
  const r = await api(`/api/holdings?account=${scope}&status=${R.status}&limit=${R.limit}&offset=${R.offset}`);
  if (r.total && R.offset >= r.total) { R.offset = Math.max(0, (Math.ceil(r.total / R.limit) - 1) * R.limit); return renderResale(view, isRefresh); }
  const t = r.totals;
  const accs = scopedAccounts();
  const off = accs.filter((a) => !a.settings.autoRelist);
  const banners = off.length ? [banner('', 'info', `Auto-sell is off for ${off.map((a) => `<b>${esc(a.label)}</b>`).join(', ')}. Bought gifts are tracked, but listed only with <b>List now</b>. Turn it on in <a href="#accounts">Telegram accounts</a> → settings.`)] : [];
  const head = `${banners.join('')}
    <div class="tiles">${[
      ['clock', 'bg-gold', 'Waiting to list', int(t.waiting), 'bought, not listed yet'],
      ['gift', 'bg-pink', 'Listed', int(t.listed), t.listed ? `★ ${int(t.listedStars)} asking in total` : 'for sale now'],
      ['check', 'bg-teal', 'Sold', int(t.sold), `${int(t.kept)} kept`],
      ['star', 'bg-blue', 'Received', stars(t.revenueStars), 'from sales, after fees'],
      ['close', 'bg-grey', 'Telegram fees', stars(t.feeStars), 'kept by Telegram on sales'],
      ['money', 'bg-green', 'Profit', stars(t.profitStars), `≈ ${usd(t.profitCents)} · sold gifts only`, t.profitStars < 0 ? 'hero neg' : 'hero'],
    ].map(([ic, bg, l, v, s, cls = '']) => `<div class="tile ${cls}"><div class="t-ico ${bg}">${icon(ic)}</div>
      <div class="grow"><div class="label">${esc(l)}</div><div class="value">${v}</div><div class="sub">${esc(s)}</div></div></div>`).join('')}</div>`;

  const counts = { all: null, waiting: t.waiting, listed: t.listed, sold: t.sold, kept: t.kept, problems: t.problems };
  const tabs = Object.keys(counts).map((s) => `<button class="tab ${s === R.status ? 'active' : ''}" data-rstatus="${s}" role="tab">${{ all: 'All', problems: 'Problems' }[s] || HOLD_STATUS[s][2]}${counts[s] ? `<span class="count">${int(counts[s])}</span>` : ''}</button>`).join('');

  const rows = r.holdings.map((h) => {
    const acc = S.accounts.find((a) => a.id === h.account_id);
    const canAct = acc?.access.control && has('targets.manage');
    const profit = h.status === 'sold' ? h.sold_net_stars - h.buy_stars : null;
    const sub2 = h.status === 'sold' ? `sold ${when(h.sold_at)} · Telegram fee ★ ${int(h.fee_stars)}`
      : h.status === 'listed' ? `listed ${when(h.listed_at)}${h.floor_stars ? ` · cheapest Stars listing was ★ ${int(h.floor_stars)}` : ''}` : '';
    return `<div class="li">
      ${avatar(h.gift_title || h.gift_name, h.gift_name)}
      <div class="li-main">
        <div class="li-title"><span class="tt">${esc(h.gift_title || h.gift_name)}</span></div>
        <div class="li-sub">${nftLink(h.gift_name)} · bought for <span class="star-ico">★</span>${int(h.buy_stars)} on ${when(h.bought_at)}${S.accounts.length > 1 ? ` · ${esc(h.account_label)}` : ''}</div>
        ${sub2 ? `<div class="li-sub small">${esc(sub2)}</div>` : ''}
        ${h.note ? `<div class="li-sub small ${h.status === 'failed' ? 'neg' : ''}">${esc(h.note)}</div>` : ''}
        ${canAct && ['waiting', 'kept', 'failed'].includes(h.status) ? `<div class="row" style="margin-top:6px;gap:6px">
          <button class="btn primary small" data-hold="list" data-id="${h.id}">List now</button>
          ${h.status === 'waiting' ? `<button class="btn small" data-hold="keep" data-id="${h.id}">Keep</button>` : ''}</div>` : ''}
      </div>
      <div class="li-cols">
        <div class="li-col opt"><div class="k">Price</div><div class="v">${stars(h.list_stars)}</div></div>
        <div class="li-col opt"><div class="k">Received</div><div class="v">${stars(h.sold_net_stars)}</div></div>
        <div class="li-col"><div class="k">Profit</div><div class="v ${profit > 0 ? 'pos' : profit < 0 ? 'neg' : ''}">${profit == null ? '—' : `${profit > 0 ? '+' : ''}${int(profit)} ★`}</div></div>
      </div>
      <div class="li-side"><span class="li-time">${esc(shortTime(h.sold_at || h.listed_at || h.bought_at))}</span>${pill(...(HOLD_STATUS[h.status] || ['neutral', '•', h.status]))}</div>
    </div>`;
  }).join('');
  const body = `<div class="list">${rows || emptyState('money', R.status !== 'all' ? 'Nothing here.' : 'No gifts bought yet. When an offer is accepted, the gift shows up here and is listed for sale if auto-sell is on.')}</div>
    ${r.total ? pagerHtml(r.total, R.offset, R.limit) : ''}`;

  if (isRefresh && $('#resale-body')) {
    $('#rs-head').innerHTML = head; $('#rs-tabs').innerHTML = tabs; $('#resale-body').innerHTML = body;
    bindResale(view);
    return;
  }
  view.innerHTML = `<div id="rs-head">${head}</div>
    <div class="card flush">
      <div style="padding:12px 16px 0">
        <div class="tabs" role="tablist" id="rs-tabs">${tabs}</div>
        <p class="hint" style="margin:0 0 10px">Gifts bought through accepted offers, including offers you send by hand in the Telegram app. Auto-sell lists each one ${accs.length === 1 ? `${esc(accs[0].settings.relistDiscountPct)}%` : 'a set percentage'} below the cheapest listing of the same gift that can be bought with Stars (TON-only listings are ignored), once Telegram allows resale. Profit counts only sold gifts: Stars received after Telegram's fee, minus the price paid.</p>
      </div>
      <div id="resale-body">${body}</div>
    </div>`;
  bindResale(view);
}

function bindResale(view) {
  const R = S.resale;
  $$('[data-rstatus]', view).forEach((b) => b.addEventListener('click', () => { R.status = b.dataset.rstatus; R.offset = 0; renderResale(view, true); }));
  $$('[data-hold]', view).forEach((b) => b.addEventListener('click', run(async () => {
    b.disabled = true;
    await api(`/api/holdings/${b.dataset.id}/${b.dataset.hold}`, { method: 'POST', body: {} });
    toast(b.dataset.hold === 'list' ? 'It will be listed within a few minutes' : 'Kept: it will not be listed');
    renderResale(view, true);
  })));
  bindPager($('#resale-body'), R, () => renderResale(view, true));
}

// ------------------------------------------------------- star transactions
async function renderStars(view) {
  await loadAccounts();
  const tx = S.tx;
  const ready = S.accounts.filter((a) => a.telegram.state === 'ready');
  if (!ready.length) {
    view.innerHTML = `<div class="card">${emptyState('star', 'Connect a Telegram account to see its Star balance and transactions.')}<div class="row" style="justify-content:center"><a class="btn primary" href="#accounts">Telegram accounts</a></div></div>`;
    return;
  }
  if (!ready.some((a) => a.id === tx.accountId)) { tx.accountId = ready[0].id; tx.cursors = ['']; tx.page = 0; }
  const offset = tx.cursors[tx.page] || '';
  const dirQ = tx.direction === 'all' ? '' : `&direction=${tx.direction}`;
  const listHtml = '<div class="list" id="tx-list"><div class="empty">Loading…</div></div>';
  view.innerHTML = `<div class="card flush">
      <div class="stars-hero">${icon('star', 'big-star')}
        <div class="bal" id="tx-bal">${icon('star')}<span>${int(ready.find((a) => a.id === tx.accountId)?.engine.budget.balance)}</span></div>
        <div class="muted">Star balance</div>
        ${ready.length > 1 ? `<div style="margin-top:12px"><select id="tx-acc" aria-label="Account">${ready.map((a) => `<option value="${a.id}" ${a.id === tx.accountId ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select></div>` : ''}
      </div>
      <div style="padding:0 16px">
        <div class="tabs" role="tablist">${[['all', 'All transactions'], ['in', 'Incoming'], ['out', 'Outgoing']].map(([k, l]) => `<button class="tab ${tx.direction === k ? 'active' : ''}" data-dir="${k}" role="tab">${l}</button>`).join('')}</div>
      </div>
      ${listHtml}
      <div class="pager" id="tx-pager"></div>
    </div>`;
  $('#tx-acc')?.addEventListener('change', (e) => { tx.accountId = Number(e.target.value); tx.cursors = ['']; tx.page = 0; renderStars(view); });
  $$('[data-dir]', view).forEach((b) => b.addEventListener('click', () => { tx.direction = b.dataset.dir; tx.cursors = ['']; tx.page = 0; renderStars(view); }));

  let r;
  try {
    r = await api(`/api/accounts/${tx.accountId}/transactions?limit=${tx.limit}&offset=${encodeURIComponent(offset)}${dirQ}`);
  } catch (e) { $('#tx-list').innerHTML = emptyState('warn', e.message); $('#tx-pager').remove(); return; }
  $('#tx-bal span').textContent = int(r.balance);
  if (r.next_offset) tx.cursors[tx.page + 1] = r.next_offset; else tx.cursors.length = tx.page + 1;
  $('#tx-list').innerHTML = r.transactions.map((t) => {
    const out = t.stars < 0;
    return `<div class="li">
      <div class="avatar ${out ? 'bg-orange' : 'bg-green'}">${icon(out ? 'arrowOut' : 'arrowIn')}</div>
      <div class="li-main"><div class="li-title"><span class="tt">${esc(t.type)}</span>${t.is_refund ? pill('info', '↺', 'Refund') : ''}</div>
        <div class="li-sub">${when(t.date)}${t.gift ? ` · ${nftLink(t.gift)}` : ''}</div></div>
      <div class="li-side"><span class="${out ? 'neg' : 'pos'}" style="font-weight:600;font-size:16px">${out ? '−' : '+'}${int(Math.abs(t.stars))} <span class="star-ico">★</span></span></div>
    </div>`;
  }).join('') || emptyState('star', tx.page ? 'No more transactions.' : 'No Star transactions yet.');
  const hasNext = !!r.next_offset;
  $('#tx-pager').innerHTML = `<span class="muted small">Page ${tx.page + 1}${hasNext ? '' : ' (last)'}</span>
    <div class="pages">
      <button class="pg" id="tx-first" ${tx.page === 0 ? 'disabled' : ''} aria-label="First page">1</button>
      <button class="pg" id="tx-prev" ${tx.page === 0 ? 'disabled' : ''} aria-label="Previous page">${icon('left', 'sm')}</button>
      <span class="pg active">${tx.page + 1}</span>
      <button class="pg" id="tx-next" ${hasNext ? '' : 'disabled'} aria-label="Next page">${icon('right', 'sm')}</button>
    </div>
    <select id="tx-size" aria-label="Rows per page">${[25, 50, 100].map((s) => `<option value="${s}" ${s === tx.limit ? 'selected' : ''}>${s} / page</option>`).join('')}</select>`;
  $('#tx-first').addEventListener('click', () => { tx.page = 0; renderStars(view); });
  $('#tx-prev').addEventListener('click', () => { tx.page = Math.max(0, tx.page - 1); renderStars(view); });
  $('#tx-next').addEventListener('click', () => { tx.page += 1; renderStars(view); });
  $('#tx-size').addEventListener('change', (e) => { tx.limit = Number(e.target.value); tx.cursors = ['']; tx.page = 0; renderStars(view); });
}

// -------------------------------------------------------------- accounts
const SETTING_FIELDS = [
  ['discovery', 'Find targets by', 'where the engine looks for gifts', 'select', [['targets', 'Username targets'], ['catalog', 'Random catalog gifts']]],
  ['canaryUsername', 'Canary username', 'optional: a profile you know shows gifts; checks pause while it shows none', 'text'],
  ['relistDiscountPct', 'Auto-sell discount', '% below the cheapest Stars listing', 'number', 1],
  ['priceStars', 'Offer price', 'Stars per offer', 'number', 1],
  ['minValueUsd', 'Minimum gift value', 'USD, Telegram\'s value estimate', 'number', 0.01],
  ['dailyLimit', 'Offers per day', 'spread evenly across the day', 'number', 1],
  ['maxOffersPerOwner', 'Max offers per owner', 'lifetime, per person', 'number', 1],
  ['offerDurationHours', 'Offer lifetime', 'how long the owner can accept', 'duration'],
  ['regiftCooldownHours', 'Re-offer cooldown', 'hours, per gift and per owner', 'number', 1],
  ['collectionFloorMinUsd', 'Collection floor filter', 'only scan collections with floor ≥ USD', 'number', 0.01],
  ['starUsdRate', 'USD per Star', 'used for profit figures', 'number', 0.0001],
  ['valueUnitsPerUsd', 'Value units per USD', '100 = Telegram reports cents', 'number', 1],
  ['scanDelaySec', 'Lookup delay', 'seconds between gift lookups', 'number', 1],
  ['checkWorkers', 'Check speed', '"Check on Telegram": usernames checked at once (1–20)', 'number', 1],
  ['minGapSec', 'Minimum gap', 'seconds between two offers', 'number', 1],
];

async function renderAccounts(view) {
  await loadAccounts();
  const addForm = has('accounts.own') ? `<div class="card">
      <div class="section-title">Add a Telegram account</div>
      <p class="hint" style="margin:0 0 12px">Get <b>api_id</b> and <b>api_hash</b> at <a href="https://my.telegram.org/apps" target="_blank" rel="noopener">my.telegram.org</a> → API development tools. The bot logs in as this user account, because only user accounts can make gift offers.</p>
      <form id="add-acc" class="cards" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px">
        <div class="field"><input name="label" id="a-l" placeholder=" " required><label for="a-l">Label</label></div>
        <div class="field"><input name="phone" id="a-p" placeholder=" " required inputmode="tel"><label for="a-p">Phone (+964…)</label></div>
        <div class="field"><input name="api_id" id="a-i" placeholder=" " required inputmode="numeric"><label for="a-i">api_id</label></div>
        <div class="field"><input name="api_hash" id="a-h" placeholder=" " required><label for="a-h">api_hash</label></div>
        <button class="btn primary" style="height:54px">${icon('plus', 'sm')} Add account</button>
      </form></div>` : '';
  view.innerHTML = addForm + (S.accounts.map(accountCard).join('') || `<div class="card">${emptyState('phone', 'No Telegram accounts yet.')}</div>`);

  $('#add-acc')?.addEventListener('submit', run(async (ev) => {
    ev.preventDefault();
    await api('/api/accounts', { method: 'POST', body: Object.fromEntries(new FormData(ev.target)) });
    toast('Account added. Tap Connect to log in to Telegram.');
    renderAccounts(view);
  }));

  $$('[data-acc-action]', view).forEach((btn) => btn.addEventListener('click', run(async () => {
    const id = btn.dataset.id; const act = btn.dataset.accAction;
    if (act === 'delete' && !await confirmDlg('Delete account', 'Delete this account, its Telegram session and all its offer history?', 'Delete', true)) return;
    if (act === 'logout' && !await confirmDlg('Log out of Telegram', 'You will need a new login code to reconnect.', 'Log out', true)) return;
    btn.disabled = true;
    if (act === 'delete') await api(`/api/accounts/${id}`, { method: 'DELETE', body: {} });
    else await api(`/api/accounts/${id}/${act}`, { method: 'POST', body: {} });
    renderAccounts(view);
  })));

  $$('form[data-prompt]', view).forEach((f) => f.addEventListener('submit', run(async (ev) => {
    ev.preventDefault();
    const value = new FormData(f).get('value');
    f.querySelector('button').disabled = true;
    await api(`/api/accounts/${f.dataset.prompt}/auth`, { method: 'POST', body: { value } });
    renderAccounts(view);
  })));

  $$('form[data-settings]', view).forEach((f) => f.addEventListener('submit', run(async (ev) => {
    ev.preventDefault();
    const a = S.accounts.find((x) => String(x.id) === f.dataset.settings);
    const body = {};
    for (const [k] of SETTING_FIELDS) body[k] = f.elements[k].value;
    body.dryRun = f.elements.dryRun.checked;
    body.skipPaidMessageUsers = f.elements.skipPaidMessageUsers.checked;
    body.autoRelist = f.elements.autoRelist.checked;
    body.saveCatalogOwners = f.elements.saveCatalogOwners.checked;
    if (a.settings.dryRun && !body.dryRun
      && !await confirmDlg('Turn off dry run?', `The engine for "${a.label}" will send REAL offers of ${body.priceStars} Stars to gift owners.`, 'Go live', true)) return;
    if (!a.settings.autoRelist && body.autoRelist
      && !await confirmDlg('Turn on auto-sell?', `Gifts "${a.label}" buys through accepted offers from now on, including offers you send by hand in the Telegram app, will be listed for sale ${body.relistDiscountPct}% below the cheapest Stars listing of the same gift, as soon as Telegram allows. Telegram keeps a fee when a gift sells.`, 'Turn on')) return;
    await api(`/api/accounts/${a.id}/settings`, { method: 'PATCH', body });
    toast('Settings saved');
    renderAccounts(view);
  })));

  $$('form[data-members]', view).forEach((f) => f.addEventListener('submit', run(async (ev) => {
    ev.preventDefault();
    const fd = new FormData(f);
    await api(`/api/accounts/${f.dataset.members}/members`, { method: 'POST', body: { username: fd.get('username'), can_control: fd.get('can_control') === 'on' } });
    renderAccounts(view);
  })));
  $$('[data-member-remove]', view).forEach((b) => b.addEventListener('click', run(async () => {
    await api(`/api/accounts/${b.dataset.id}/members`, { method: 'POST', body: { username: b.dataset.memberRemove, remove: true } });
    renderAccounts(view);
  })));
  bindEngineButtons(view);
}

function accountCard(a) {
  const t = a.telegram; const ctl = a.access.control;
  const canAuth = ctl && has('accounts.own');
  const canSet = ctl && has('settings.edit');
  const s = a.settings;
  const dis = canSet ? '' : 'disabled';
  const promptForm = t.prompt && canAuth ? `<form class="banner" data-prompt="${a.id}" style="flex-wrap:wrap;align-items:center">
      ${icon('key')}<div class="grow" style="min-width:200px">${esc(t.prompt.message)}</div>
      <input name="value" type="${t.prompt.kind === 'password' ? 'password' : 'text'}" autocomplete="one-time-code" required autofocus style="width:180px" aria-label="${esc(t.prompt.kind)}">
      <button class="btn primary small">Submit</button></form>` : '';
  const statusText = t.state === 'ready' ? (a.engine.running ? engineLine(a.engine) : `${t.onDemand ? 'connected' : 'online'} · engine stopped`) : t.prompt ? 'waiting for login' : t.state === 'starting' ? 'connecting…' : 'offline';
  return `<div class="card flush">
    <div style="padding:16px">
      <div class="profile">${avatar(a.tg_name || a.label, a.id, 'xl')}
        <div class="grow"><div style="font-size:19px;font-weight:600">${esc(a.label)}</div>
          <div class="status ${t.state === 'ready' ? 'on' : ''}">${esc(statusText)}</div>
          <div class="row" style="margin-top:6px;gap:6px">${tgPill(t)} ${s.dryRun ? pill('info', '◇', 'Dry run') : pill('serious', '●', 'Live')}</div></div>
      </div>
      ${t.error ? banner('danger', 'warn', esc(t.error)) : ''}
      ${promptForm}
      <dl class="kv left" style="max-width:520px">
        <dt>Telegram name</dt><dd>${esc(a.tg_name || '—')}</dd>
        <dt>Phone</dt><dd>${esc(a.phone)}</dd>
        <dt>Owner</dt><dd>${esc(a.owner)}</dd>
        <dt>Run mode</dt><dd>${a.mode === 'cron' ? `cron job · last run ${esc(ago(a.engine.lastRunAt))}` : 'always-on worker'}</dd>
        ${a.auth_state === 'authorized' ? `<dt>Star balance</dt><dd><span class="star-ico">★</span> ${int(a.engine.budget.balance)}</dd>
        <dt>Stars held by Telegram</dt><dd>${{ telegram: 'yes', none: 'no, bot reserves', unknown: 'not known yet' }[a.escrow_mode]}</dd>
        ${t.options?.gift_resale_star_count_min ? `<dt>Telegram minimum offer</dt><dd>${t.options.gift_resale_star_count_min} ★</dd>` : ''}` : ''}
      </dl>
      <div class="row">
        ${a.auth_state === 'authorized' && ctl && has('engine.control') ? (a.engine.running
          ? `<button class="btn danger" data-engine="stop" data-id="${a.id}">${icon('stop', 'sm')} Stop engine</button>`
          : `<button class="btn primary" data-engine="start" data-id="${a.id}">${icon('play', 'sm')} Start engine</button>`) : ''}
        ${canAuth ? (t.state === 'ready'
          ? `${t.onDemand ? '' : `<button class="btn" data-acc-action="disconnect" data-id="${a.id}">Disconnect</button>`}
             <button class="btn" data-acc-action="logout" data-id="${a.id}">Log out of Telegram</button>`
          : (!t.prompt && t.state !== 'starting' ? `<button class="btn primary" data-acc-action="connect" data-id="${a.id}">${icon('phone', 'sm')} Connect</button>` : '')) : ''}
        ${a.access.owner || has('accounts.all') ? `<button class="btn danger" data-acc-action="delete" data-id="${a.id}">Delete</button>` : ''}
      </div>
    </div>
    <form data-settings="${a.id}" style="border-top:8px solid var(--bg)">
      <div class="section-title" style="padding:14px 16px 4px;margin:0">Offer settings</div>
      <div class="set-row"><label for="dr-${a.id}"><b>Dry run</b><span class="desc">Find targets and log them, but send no offers</span></label>
        <input type="checkbox" class="switch" id="dr-${a.id}" name="dryRun" ${s.dryRun ? 'checked' : ''} ${dis}></div>
      <div class="set-row"><label for="sp-${a.id}">Skip paid-message owners<span class="desc">Never pay extra Stars to send an offer</span></label>
        <input type="checkbox" class="switch" id="sp-${a.id}" name="skipPaidMessageUsers" ${s.skipPaidMessageUsers ? 'checked' : ''} ${dis}></div>
      <div class="set-row"><label for="ar-${a.id}"><b>Auto-sell bought gifts</b><span class="desc">List gifts bought through accepted offers ${esc(s.relistDiscountPct)}% below the cheapest Stars listing, when Telegram allows resale</span></label>
        <input type="checkbox" class="switch" id="ar-${a.id}" name="autoRelist" ${s.autoRelist ? 'checked' : ''} ${dis}></div>
      <div class="set-row"><label for="sc-${a.id}">Save catalog gift owners<span class="desc">In random catalog mode, save the username of each gift owner Telegram shows to Username targets (marked "from catalog")</span></label>
        <input type="checkbox" class="switch" id="sc-${a.id}" name="saveCatalogOwners" ${s.saveCatalogOwners ? 'checked' : ''} ${dis}></div>
      <div class="set-grid">${SETTING_FIELDS.map(([k, label, desc, type, extra]) => `<div class="set-row">
        <label for="${k}-${a.id}">${esc(label)}<span class="desc">${esc(desc)}</span></label>
        ${type === 'duration'
          ? `<select id="${k}-${a.id}" name="${k}" ${dis}>${S.durations.map((h) => `<option value="${h}" ${h === s[k] ? 'selected' : ''}>${h} hours</option>`).join('')}</select>`
          : type === 'select'
            ? `<select id="${k}-${a.id}" name="${k}" class="wide" ${dis}>${extra.map(([v, l]) => `<option value="${v}" ${v === s[k] ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
            : type === 'text'
              ? `<input id="${k}-${a.id}" name="${k}" type="text" value="${esc(s[k])}" placeholder="@username" autocomplete="off" ${dis}>`
              : `<input id="${k}-${a.id}" name="${k}" type="number" step="${extra}" value="${esc(s[k])}" ${dis}>`}</div>`).join('')}</div>
      ${canSet ? '<div style="padding:8px 16px 16px"><button class="btn primary">Save settings</button></div>' : ''}
    </form>
    ${(a.access.owner || has('accounts.all')) ? `<div style="border-top:8px solid var(--bg);padding:14px 16px 16px">
      <div class="section-title">Shared with</div>
      <div class="row" style="gap:6px">${a.members.map((m) => `<span class="pill neutral" data-icon="${m.can_control ? '⚙' : '👁'}">${esc(m.username)}
        <button class="icon-btn" style="width:22px;height:22px" data-member-remove="${esc(m.username)}" data-id="${a.id}" aria-label="Remove ${esc(m.username)}">${icon('close', 'sm')}</button></span>`).join('') || '<span class="muted small">Only you (and admins).</span>'}</div>
      <form class="row" data-members="${a.id}" style="margin-top:10px"><input name="username" placeholder="Username" required aria-label="Username to share with">
        <label class="row small" style="gap:6px"><input type="checkbox" class="switch" name="can_control"> can control</label><button class="btn small">Share</button></form>
    </div>` : ''}
  </div>`;
}

// ----------------------------------------------------------- collections
async function renderCollections(view) {
  await loadAccounts();
  const r = await api('/api/collections');
  const ready = S.accounts.filter((a) => a.telegram.state === 'ready' && a.access.control);
  const manage = has('collections.manage');
  const valid = r.collections.filter((c) => c.valid);
  const invalid = r.collections.length - valid.length;
  const rows = valid.map((c) => `<div class="li">
      ${avatar(c.title || c.prefix, c.prefix)}
      <div class="li-main"><div class="li-title"><span class="tt">${esc(c.title || c.prefix)}</span></div>
        <div class="li-sub"><a href="https://t.me/nft/${encodeURIComponent(c.prefix)}-1" target="_blank" rel="noopener">${esc(c.prefix)}</a> · ${int(c.total_upgraded)} upgraded · ${int(c.listed_count)} listed</div>
        <div class="li-sub small">scanned ${int(c.scanned_count)} · targets ${int(c.eligible_count)} · synced ${when(c.last_synced)}</div></div>
      <div class="li-cols"><div class="li-col"><div class="k">Floor</div><div class="v">${c.floor_stars ? `★ ${int(c.floor_stars)}` : '—'}</div></div>
        <div class="li-col"><div class="k">Floor value</div><div class="v">${usd(c.floor_usd_cents)}</div></div></div>
      ${manage ? `<input type="checkbox" class="switch" data-col="${c.id}" ${c.enabled ? 'checked' : ''} aria-label="Scan ${esc(c.prefix)}">` : ''}
    </div>`).join('');
  view.innerHTML = `
    <div class="card">
      <div class="section-title">Tools</div>
      ${ready.length ? `<div class="row" style="margin-bottom:10px">
          ${ready.length > 1 ? `<select id="col-acc" aria-label="Telegram account">${ready.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join('')}</select>` : `<input type="hidden" id="col-acc" value="${ready[0].id}">`}
          <div class="search">${icon('gift', 'sm')}<input id="gift-name" placeholder="Gift name, e.g. DeskCalendar-1350" aria-label="Gift name"></div>
          <button class="btn primary" id="gift-check">Check gift</button>
        </div>
        ${manage ? `<div class="row"><div class="search">${icon('grid', 'sm')}<input id="col-prefix" placeholder="Collection, e.g. PlushPepe" aria-label="Collection name"></div>
          <button class="btn" id="col-add">${icon('plus', 'sm')} Add</button>
          <button class="btn" id="col-sync">${icon('refresh', 'sm')} Sync all</button></div>` : ''}
        <p class="hint">"Check gift" shows exactly what the engine sees. Try a gift you know the value of (the app shows "Value ~$10" for DeskCalendar-1350) and confirm <code>interpreted_usd</code> matches.</p>`
        : `<p class="hint" style="margin:0">Connect a Telegram account to check gifts and sync collections.</p>`}
      <pre class="json hidden" id="gift-out"></pre>
    </div>
    <div class="card flush">
      <div class="section-title">Collections · ${int(valid.length)}${invalid ? ` <span class="muted small">(${invalid} names not found)</span>` : ''}</div>
      <p class="hint" style="padding:0 16px">Used only by accounts whose <b>Find targets by</b> is <i>Random catalog gifts</i>: the engine then samples random gifts from enabled collections whose floor is at least the account's "Collection floor filter". Accounts set to <i>Username targets</i> check imported usernames instead.</p>
      <div class="list">${rows || emptyState('grid', 'No collections yet. Tap "Sync all", or start an engine and it will sync on its own.')}</div>
    </div>`;
  const accId = () => $('#col-acc')?.value;
  $('#gift-check')?.addEventListener('click', run(async () => {
    const out = $('#gift-out');
    out.classList.remove('hidden'); out.textContent = 'Asking Telegram…';
    try {
      const res = await api('/api/tools/gift', { method: 'POST', body: { accountId: accId(), name: $('#gift-name').value } });
      out.textContent = JSON.stringify(res, null, 2);
    } catch (e) { out.textContent = e.message; }
  }));
  $('#col-add')?.addEventListener('click', run(async () => {
    await api('/api/collections', { method: 'POST', body: { accountId: accId(), prefix: $('#col-prefix').value } });
    toast('Collection added'); renderCollections(view);
  }));
  $('#col-sync')?.addEventListener('click', run(async () => {
    const res = await api('/api/collections/sync', { method: 'POST', body: { accountId: accId() } });
    toast(res.message);
  }));
  $$('[data-col]', view).forEach((cb) => cb.addEventListener('change', run(async () => {
    await api(`/api/collections/${cb.dataset.col}`, { method: 'PATCH', body: { enabled: cb.checked } });
    toast(cb.checked ? 'Collection enabled' : 'Collection disabled');
  })));
}

// ------------------------------------------------------------------ users
async function renderUsers(view) {
  const r = await api('/api/users');
  const pending = r.users.filter((u) => u.status === 'pending');
  const STATUS = { active: ['good', '✓', 'Active'], pending: ['warning', '●', 'Pending'], disabled: ['neutral', '○', 'Disabled'] };
  view.innerHTML = `${pending.length ? banner('warn', 'people', `<b>${pending.length}</b> user(s) waiting for approval.`) : ''}
    <div class="card flush">
      <div class="section-title">Users · ${r.users.length}</div>
      <p class="hint" style="padding:0 16px">New signups start as <b>pending operators</b>. Approve them, pick a role, then fine-tune permissions. Admins always have every permission.</p>
      <div class="list">${r.users.map((u) => `<div data-user="${u.id}">
        <div class="li clickable" data-toggle="${u.id}">
          ${avatar(u.username, u.username)}
          <div class="li-main"><div class="li-title"><span class="tt">${esc(u.username)}</span>${u.id === S.user.id ? '<span class="muted small">(you)</span>' : ''}</div>
            <div class="li-sub" style="text-transform:capitalize">${esc(u.role)} · joined ${when(u.created_at)} · last login ${when(u.last_login)}</div></div>
          <div class="li-side">${pill(...STATUS[u.status])}
            ${u.status === 'pending' ? `<button class="btn primary small" data-u="approve">Approve</button>` : ''}</div>
        </div>
        <div class="hidden" data-panel="${u.id}" style="background:var(--surface-2);padding:14px 16px">
          <div class="row" style="margin-bottom:12px">
            <label class="row small">Role <select data-f="role">${Object.keys(S.roles).map((ro) => `<option ${ro === u.role ? 'selected' : ''}>${ro}</option>`).join('')}</select></label>
            <label class="row small">Status <select data-f="status">${['pending', 'active', 'disabled'].map((st) => `<option ${st === u.status ? 'selected' : ''}>${st}</option>`).join('')}</select></label>
            <button class="btn primary small" data-u="save">Save</button>
            <button class="btn small" data-u="pw">${icon('key', 'sm')} Reset password</button>
            ${u.id !== S.user.id ? '<button class="btn danger small" data-u="delete">Delete</button>' : ''}
          </div>
          <div class="section-title">Permissions</div>
          <div class="card flush" style="margin:0">${Object.entries(S.permDefs).map(([p, d]) => `<div class="set-row">
            <label for="p-${u.id}-${p}">${esc(d)}<span class="desc"><code>${p}</code></span></label>
            <input type="checkbox" class="switch" id="p-${u.id}-${p}" value="${p}" ${u.permissions.includes(p) ? 'checked' : ''} ${u.role === 'admin' ? 'disabled' : ''}></div>`).join('')}</div>
          ${u.role === 'admin' ? '<p class="hint">Admins have every permission.</p>' : '<button class="btn primary small" data-u="saveperms" style="margin-top:10px">Save permissions</button>'}
        </div></div>`).join('')}</div></div>`;

  $$('[data-toggle]', view).forEach((li) => li.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    $(`[data-panel="${li.dataset.toggle}"]`, view).classList.toggle('hidden');
  }));
  $$('[data-u]', view).forEach((b) => b.addEventListener('click', run(async () => {
    const wrap = b.closest('[data-user]');
    const id = wrap.dataset.user;
    const panel = $(`[data-panel="${id}"]`, wrap);
    const act = b.dataset.u;
    if (act === 'delete') {
      if (!await confirmDlg('Delete user', 'Delete this user and all Telegram accounts they own?', 'Delete', true)) return;
      await api(`/api/users/${id}`, { method: 'DELETE', body: {} });
    } else if (act === 'pw') {
      const v = await dialog({ title: 'Reset password', ok: 'Save', fields: [{ name: 'password', label: 'New password (8+ characters)', type: 'password', autocomplete: 'new-password' }] });
      if (!v) return;
      await api(`/api/users/${id}`, { method: 'PATCH', body: v });
      toast('Password reset');
      return;
    } else if (act === 'saveperms') {
      const permissions = $$('input.switch', panel).filter((c) => c.checked).map((c) => c.value);
      await api(`/api/users/${id}`, { method: 'PATCH', body: { permissions } });
    } else if (act === 'approve') {
      await api(`/api/users/${id}`, { method: 'PATCH', body: { status: 'active' } });
    } else {
      await api(`/api/users/${id}`, { method: 'PATCH', body: { role: $('[data-f=role]', panel).value, status: $('[data-f=status]', panel).value } });
    }
    toast('Saved');
    renderUsers(view);
  })));
}

// ------------------------------------------------------------------- logs
async function renderLogs(view, isRefresh) {
  const L = S.logs;
  const scope = $('#scope-account').value;
  const r = await api(`/api/logs?account=${scope}&level=${L.level}&q=${encodeURIComponent(L.q)}&limit=${L.limit}&offset=${L.offset}`);
  const LV = { info: ['bg-blue', 'info'], warn: ['bg-gold', 'warn'], error: ['bg-red', 'warn'] };
  const body = `<div class="list">${r.logs.map((l) => `<div class="li" style="min-height:54px">
      <div class="avatar sm ${(LV[l.level] || LV.info)[0]}">${icon((LV[l.level] || LV.info)[1])}</div>
      <div class="li-main"><div class="li-sub" style="color:var(--text-primary);white-space:normal">${esc(l.msg)}</div>
        <div class="li-sub small">${esc(l.account_label || 'system')}</div></div>
      <div class="li-side"><span class="li-time">${when(l.ts)}</span></div></div>`).join('') || emptyState('list', 'Nothing logged yet.')}</div>
    ${r.total ? pagerHtml(r.total, L.offset, L.limit, [50, 100, 200]) : ''}`;
  if (isRefresh && $('#logs-body')) { $('#logs-body').innerHTML = body; bindPager($('#logs-body'), L, () => renderLogs(view, true)); return; }
  view.innerHTML = `<div class="card flush">
    <div style="padding:12px 16px 0">
      <div class="tabs" role="tablist">${[['all', 'All'], ['info', 'Info'], ['warn', 'Warnings'], ['error', 'Errors']].map(([k, l]) => `<button class="tab ${L.level === k ? 'active' : ''}" data-level="${k}" role="tab">${l}</button>`).join('')}</div>
      <div class="row" style="margin-bottom:8px"><div class="search">${icon('search', 'sm')}<input id="lg-q" placeholder="Search log" value="${esc(L.q)}" aria-label="Search log"></div></div>
    </div>
    <div id="logs-body">${body}</div></div>`;
  $$('[data-level]', view).forEach((b) => b.addEventListener('click', () => { L.level = b.dataset.level; L.offset = 0; renderLogs(view); }));
  let deb;
  $('#lg-q').addEventListener('input', (e) => { clearTimeout(deb); deb = setTimeout(() => { L.q = e.target.value; L.offset = 0; renderLogs(view, true); }, 300); });
  bindPager($('#logs-body'), L, () => renderLogs(view, true));
}

// ------------------------------------------------------------------ start
boot().catch(() => showAuth());
