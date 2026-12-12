'use strict';
const path = require('path');
const fs = require('fs');
const EventEmitter = require('events');
const tdl = require('tdl');
const { getTdjson } = require('prebuilt-tdlib');
const { db, log, DATA_DIR } = require('./db');

tdl.configure({ tdjson: getTdjson(), verbosityLevel: 1 });

const TDLIB_DIR = path.join(DATA_DIR, 'tdlib');

/** Seconds to wait if the error is a Telegram flood limit, else 0. */
function floodSeconds(err) {
  if (!err) return 0;
  const m = /retry after (\d+)|FLOOD_WAIT_(\d+)/i.exec(err.message || '');
  if (m) return Number(m[1] || m[2]);
  return err.code === 429 ? 60 : 0;
}

/**
 * One logged-in Telegram user account (a TDLib client).
 * state: stopped | starting | waiting_phone | waiting_code | waiting_password |
 *        waiting_email | waiting_email_code | ready | error
 */
class TgSession extends EventEmitter {
  constructor(accountId) {
    super();
    this.accountId = accountId;
    this.client = null;
    this.state = 'stopped';
    this.prompt = null;        // { kind, message, reject } while waiting for login input
    this.lastError = null;
    this.me = null;
    this.balance = null;
    this.floodUntil = Number(this.account()?.flood_until || 0);
    this.options = {};
    this.nonInteractive = false; // cron runs must never wait for a login code
  }

  account() {
    return db.prepare('SELECT * FROM accounts WHERE id = ?').get(this.accountId);
  }

  dir() { return path.join(TDLIB_DIR, String(this.accountId)); }

  get ready() { return this.state === 'ready' && !!this.client; }

  async start() {
    if (this.client) return;
    const acc = this.account();
    if (!acc) throw new Error('Account not found');
    this.state = 'starting';
    this.lastError = null;
    const client = tdl.createClient({
      apiId: Number(acc.api_id),
      apiHash: acc.api_hash,
      databaseDirectory: path.join(this.dir(), 'db'),
      filesDirectory: path.join(this.dir(), 'files'),
      tdlibParameters: {
        device_model: 'Gift Offer Desk',
        application_version: '1.0',
        system_language_code: 'en',
      },
    });
    this.client = client;
    client.on('error', (e) => log(this.accountId, 'error', `TDLib: ${e.message || e}`));
    client.on('update', (u) => this._onUpdate(u));
    client.on('close', () => {
      if (this.client === client) { this.client = null; this.state = 'stopped'; this.emit('stopped'); }
    });

    try {
      await client.login(() => ({
        type: 'user',
        getPhoneNumber: async (retry) => (retry ? this._ask('phone', 'Telegram rejected the phone number. Enter it again (international format).') : acc.phone),
        getAuthCode: (retry) => this._ask('code', retry ? 'Wrong code. Enter the login code again.' : 'Enter the login code Telegram sent to your app or SMS.'),
        getPassword: (hint, retry) => this._ask('password', `${retry ? 'Wrong password. ' : ''}Enter your two-step verification password${hint ? ` (hint: ${hint})` : ''}.`),
        getEmailAddress: () => this._ask('email', 'Telegram asks for a login email address.'),
        getEmailCode: () => this._ask('email_code', 'Enter the code Telegram sent to your email.'),
        confirmOnAnotherDevice: (link) => log(this.accountId, 'info', `Confirm login on another device: ${link}`),
        getName: async () => { throw new Error('This phone number has no Telegram account. Sign up in the Telegram app first.'); },
      }));
    } catch (e) {
      this.lastError = e.message || String(e);
      db.prepare('UPDATE accounts SET auth_error = ?, auth_prompt = NULL, auth_answer = NULL WHERE id = ?').run(this.lastError, this.accountId);
      log(this.accountId, 'error', `Login failed: ${this.lastError}`);
      await this.stop().catch(() => {});
      this.state = 'error';
      return;
    }
    db.prepare('UPDATE accounts SET auth_error = NULL, auth_prompt = NULL, auth_answer = NULL WHERE id = ?').run(this.accountId);

    this.me = await this.invoke({ _: 'getMe' });
    const name = [this.me.first_name, this.me.last_name].filter(Boolean).join(' ');
    db.prepare("UPDATE accounts SET tg_user_id = ?, tg_name = ?, auth_state = 'authorized' WHERE id = ?")
      .run(this.me.id, name + (this.me.usernames?.active_usernames?.[0] ? ` (@${this.me.usernames.active_usernames[0]})` : ''), this.accountId);
    this.state = 'ready';
    log(this.accountId, 'info', `Connected to Telegram as ${name}`);
    await this.loadOptions().catch((e) => log(this.accountId, 'warn', `Could not read options: ${e.message}`));
    await this.refreshBalance().catch((e) => log(this.accountId, 'warn', `Could not read Star balance: ${e.message}`));
    this.emit('ready');
  }

  /**
   * Ask the dashboard user for login input. The prompt and the answer go
   * through the database, so any web process can show it and accept the answer.
   */
  _ask(kind, message) {
    if (this.nonInteractive) {
      return Promise.reject(new Error('Telegram needs a new login. Open Telegram accounts and click Connect.'));
    }
    db.prepare('UPDATE accounts SET auth_prompt = ?, auth_answer = NULL, auth_error = NULL WHERE id = ?')
      .run(JSON.stringify({ kind, message }), this.accountId);
    this.state = `waiting_${kind}`;
    log(this.accountId, 'info', `Login needs ${kind.replace('_', ' ')}`);
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const row = db.prepare('SELECT auth_answer FROM accounts WHERE id = ?').get(this.accountId);
        if (row?.auth_answer != null) {
          clearInterval(timer);
          this.prompt = null;
          this.state = 'starting';
          db.prepare('UPDATE accounts SET auth_prompt = NULL, auth_answer = NULL WHERE id = ?').run(this.accountId);
          resolve(String(row.auth_answer).trim());
        } else if (Date.now() - started > 10 * 60e3) {
          clearInterval(timer);
          this.prompt = null;
          reject(new Error('Login timed out: no answer within 10 minutes'));
        }
      }, 800);
      this.prompt = { kind, message, reject: (e) => { clearInterval(timer); reject(e); } };
    });
  }

  /** Submit login input from any process. */
  static submitAnswer(accountId, value) {
    const r = db.prepare('UPDATE accounts SET auth_answer = ? WHERE id = ? AND auth_prompt IS NOT NULL').run(String(value).trim(), accountId);
    if (!r.changes) throw new Error('Telegram is not waiting for input');
  }

  static storedPrompt(acc) {
    try { return acc.auth_prompt ? JSON.parse(acc.auth_prompt) : null; } catch { return null; }
  }

  async stop() {
    if (this.prompt) {
      this.prompt.reject(new Error('Login cancelled'));
      this.prompt = null;
      db.prepare('UPDATE accounts SET auth_prompt = NULL, auth_answer = NULL WHERE id = ?').run(this.accountId);
    }
    const c = this.client;
    this.client = null;
    this.state = 'stopped';
    if (c) await c.close().catch(() => {});
  }

  async logout() {
    if (this.client && this.state === 'ready') {
      await this.client.invoke({ _: 'logOut' }).catch(() => {});
    }
    await this.stop();
    fs.rmSync(this.dir(), { recursive: true, force: true });
    db.prepare("UPDATE accounts SET auth_state = 'logged_out', engine_enabled = 0 WHERE id = ?").run(this.accountId);
  }

  /** invoke() that records Telegram flood limits so callers can back off. */
  async invoke(query) {
    if (!this.client) throw new Error('Telegram is not connected');
    try {
      return await this.client.invoke(query);
    } catch (e) {
      const secs = floodSeconds(e);
      if (secs > 0) {
        this.floodUntil = Math.max(this.floodUntil, Date.now() + (secs + 5) * 1000);
        db.prepare('UPDATE accounts SET flood_until = ? WHERE id = ?').run(this.floodUntil, this.accountId);
        log(this.accountId, 'warn', `Telegram flood limit: pausing ${secs}s (${query._})`);
      }
      throw e;
    }
  }

  get flooded() { return Date.now() < this.floodUntil; }

  async loadOptions() {
    for (const name of ['gift_resale_star_count_min', 'gift_resale_star_count_max', 'gift_resale_star_earnings_per_mille']) {
      const v = await this.invoke({ _: 'getOption', name }).catch(() => null);
      if (v && 'value' in v) this.options[name] = Number(v.value);
    }
    require('./db').setState(`options:${this.accountId}`, JSON.stringify(this.options));
  }

  async refreshBalance() {
    if (!this.me) return this.balance;
    const r = await this.invoke({
      _: 'getStarTransactions',
      owner_id: { _: 'messageSenderUser', user_id: this.me.id },
      subscription_id: '',
      direction: null,
      offset: '',
      limit: 1,
    });
    this._setBalance(r.star_amount);
    return this.balance;
  }

  _setBalance(amount) {
    if (!amount) return;
    this.balance = Number(amount.star_count || 0);
    db.prepare('UPDATE accounts SET star_balance = ? WHERE id = ?').run(this.balance, this.accountId);
    this.emit('balance', this.balance);
  }

  _onUpdate(u) {
    switch (u._) {
      case 'updateOwnedStarCount':
        this._setBalance(u.star_amount);
        break;
      case 'updateNewMessage':
        this.emit('message', u.message);
        break;
      case 'updateMessageContent':
        this.emit('messageContent', u);
        break;
      case 'updateMessageSendSucceeded':
        this.emit('messageIdChanged', u.message, u.old_message_id);
        break;
      case 'updateAuthorizationState':
        if (u.authorization_state._ === 'authorizationStateLoggingOut' && this.state === 'ready') {
          log(this.accountId, 'warn', 'Telegram session was logged out');
          db.prepare("UPDATE accounts SET auth_state = 'logged_out', engine_enabled = 0 WHERE id = ?").run(this.accountId);
        }
        break;
      default:
    }
  }

  publicState(onDemand = false) {
    const acc = this.account() || {};
    const prompt = TgSession.storedPrompt(acc);
    const floodUntil = Math.max(this.floodUntil, Number(acc.flood_until || 0));
    let state = this.state;
    // In cron mode the session is opened only when needed; an authorized
    // account counts as connected.
    if (onDemand && acc.auth_state === 'authorized' && ['stopped', 'ready'].includes(state)) state = 'ready';
    if (prompt) state = `waiting_${prompt.kind}`;
    let options = this.options;
    if (!Object.keys(options).length) {
      try { options = JSON.parse(require('./db').getState(`options:${this.accountId}`) || '{}'); } catch { options = {}; }
    }
    return {
      state,
      onDemand,
      prompt,
      error: acc.auth_error || this.lastError,
      me: this.me ? { id: this.me.id, name: [this.me.first_name, this.me.last_name].filter(Boolean).join(' ') } : null,
      balance: this.balance ?? acc.star_balance ?? null,
      floodUntil: floodUntil > Date.now() ? floodUntil : null,
      options,
    };
  }
}

module.exports = { TgSession, floodSeconds };
