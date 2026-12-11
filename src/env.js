'use strict';
// Loads <app root>/.env (KEY=VALUE lines) so the web app and the cron job
// share one configuration. Real environment variables take precedence.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', '.env');
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

/**
 * worker: one long-running process does everything (pm2, VPS, desktop).
 * cron:   the web app only serves the dashboard; `node src/cron.js`,
 *         run by a cron job, does the background work (cPanel shared hosting).
 */
const RUN_MODE = process.env.RUN_MODE === 'cron' ? 'cron' : 'worker';

module.exports = { RUN_MODE };
