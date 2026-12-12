<div align="center">

# Gift Offer Desk

**Automated purchase offers for Telegram collectible gifts, with a multi-user admin dashboard.**

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)
![TDLib](https://img.shields.io/badge/TDLib-1.8.71-26A5E4?logo=telegram&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![License](https://img.shields.io/badge/license-proprietary-lightgrey)

<img src="docs/screenshots/overview-light.png" alt="Overview dashboard" width="900">

</div>

---

## Contents

- [Overview](#overview)
- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [First-run checklist](#first-run-checklist)
- [Configuration](#configuration)
- [Users, roles and permissions](#users-roles-and-permissions)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [HTTP API](#http-api)
- [Security](#security)
- [Risks and limitations](#risks-and-limitations)
- [Troubleshooting](#troubleshooting)
- [References](#references)

---

## Overview

Gift Offer Desk checks the Telegram **usernames you import** for collectible gifts that are **worth at least $25** and are **held, not listed for sale**. It sends the owner Telegram's native **"Offer to Buy"** at a fixed price (125 Stars by default), the same offer a user can send by hand from a gift's menu. When an offer is accepted, it can list the gift for sale again just below the cheapest Stars listing.

It runs continuously and paces offers through the day. It stops when the Star balance runs out and resumes when it is topped up. It tracks every offer until it is accepted, rejected or expired, and reports acceptance rate, Stars spent and profit.

The bot signs in as a regular Telegram **user account** through [TDLib](https://core.telegram.org/tdlib), Telegram's official client library. Telegram does not allow bots to make gift purchase offers.

## Features

### Offer engine

| | |
|---|---|
| **Username targets** | Checks the usernames you import, one at a time, for upgraded gifts on their profiles. Each username is checked only once, even across restarts. A random catalog mode is still available. |
| **Value filter** | Keeps only gifts Telegram values at the minimum or more (default **$25**), using Telegram's own estimate. |
| **Holder-only targeting** | Skips gifts listed for sale, owners who disabled offers, hidden owners, channels, and gifts held in a TON wallet. |
| **Fixed price** | Every offer is exactly the configured price (default **125 Stars**). Owners who charge Stars to receive messages are skipped. |
| **Daily pacing** | Up to **120 offers a day**, spread evenly over the day with random jitter. Never sent in bursts. |
| **Per-owner limits** | At most **3 offers per person** in total, one open offer at a time, and a cooldown between offers. |
| **Star budget** | Checks the balance before every offer. Reserves Stars for pending offers when Telegram does not hold them. Pauses with *Waiting for Stars* and resumes on its own. |
| **Offer lifetime** | **12 hours** by default. Telegram allows 6, 12, 24, 36, 48 or 72 hours. |
| **Dry run** | On by default. Finds targets and logs what it *would* offer without sending anything. |
| **Auto-sell** | Off by default. Lists gifts bought through accepted offers 10% below the cheapest Stars listing of the same gift, once Telegram allows resale. |

### Username targets

- Import on the **Username targets** page: paste usernames or choose a `.txt` file. One per line or comma-separated, `@` optional, `t.me` links work. The page counts valid, duplicate and invalid entries before you import.
- The engine checks one username at a time. It resolves the username, reads the upgraded gifts on that profile, and queues the gifts that pass the value and holder rules. Offers still go out at the normal daily pace.
- Results are saved in the database, so a checked username is never checked again, even after the engine or the app restarts. **Check "No gifts" again** and **Retry errors** re-queue on request.
- Statuses: *Not checked*, *Has gifts*, *No gifts*, *Not found*, *Not a person* (channels, groups, bots) and *Error*.
- Telegram limits how many usernames an account can look up. Flood waits are handled automatically, so a large list takes days.

### Resale (auto-sell)

- Every gift bought through an accepted offer appears on the **Resale** page, including offers you send by hand from the Telegram app.
- With **Auto-sell bought gifts** on, the gift is listed at the **Auto-sell discount** (default 10%) below the cheapest listing of the same gift that can be bought with Stars, as soon as Telegram allows resale. TON-only listings are ignored. Example: cheapest Stars listing 600, listed at 540.
- Gifts bought before auto-sell was turned on, and gifts you keep, are listed only with **List now**. Gifts you list yourself are never repriced.
- Revenue counts only completed sales, read from Telegram's sale transactions: Stars received after Telegram's fee (20% at the time of writing) minus the price paid. Listed gifts are not counted.

### Tracking and reporting

- Real-time status from Telegram updates, plus periodic re-checks, so answers that arrive while the app is offline are still recorded.
- Tracking runs whenever Telegram is connected, even when the engine is stopped.
- Estimated profit per offer = **value when bought** − (Stars paid × USD per Star). Resale profit counts only sold gifts.
- Dashboard totals: offers sent, pending, accepted, rejected, expired, accept rate, Stars spent, gifts listed for sale, gifts sold, and profit from sold gifts.
- Daily stacked chart with hover tooltips and a table view.

### Dashboard

- Telegram-style interface: Telegram Web colors in day mode, Telegram Desktop night blue in night mode.
- Fully responsive: on phones the menu becomes a slide-in drawer and lists use the chat-list layout.
- Numbered pagination for offers, username targets, resale and the activity log. Cursor pagination for Telegram Star transactions.
- Login inside the dashboard: phone, then code, then two-step verification password.
- Multi-user: signup with admin approval, roles, per-user permissions, and sharing of Telegram accounts.

## Screenshots

> All screenshots use generated demo data.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/offers-dark.png" alt="Offers list, night mode"><p align="center"><sub>Offers: status tabs, search, numbered pages (night mode)</sub></p></td>
    <td width="50%"><img src="docs/screenshots/stars.png" alt="Stars balance and transactions"><p align="center"><sub>Stars: balance and paginated transactions</sub></p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/account-settings.png" alt="Telegram account and offer settings"><p align="center"><sub>Telegram account: connection, engine control and offer settings</sub></p></td>
  </tr>
</table>

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/mobile-overview.png" alt="Mobile overview"><p align="center"><sub>Mobile overview</sub></p></td>
    <td width="33%"><img src="docs/screenshots/mobile-offers.png" alt="Mobile offers"><p align="center"><sub>Mobile offers</sub></p></td>
    <td width="33%"><img src="docs/screenshots/mobile-menu.png" alt="Mobile navigation drawer"><p align="center"><sub>Navigation drawer</sub></p></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    subgraph Dashboard["Web dashboard (Express + vanilla JS)"]
        UI[Admin UI] -->|JSON API| API[REST API<br/>auth · roles · permissions]
    end
    API --> MGR[Account manager]
    MGR --> S1[TDLib session<br/>account A]
    MGR --> S2[TDLib session<br/>account B]
    S1 --> E1[Offer engine A]
    S2 --> E2[Offer engine B]
    E1 & E2 --> DB[(SQLite)]
    API --> DB
    S1 & S2 <-->|MTProto| TG[Telegram]
```

**Engine loop**, per Telegram account:

```mermaid
flowchart TD
    A[Tick] --> B{Telegram ready<br/>and no rate limit?}
    B -- no --> A
    B -- yes --> C{Catalog mode and<br/>catalog stale?}
    C -- yes --> C1[Sync collections] --> A
    C -- no --> D{Time for next offer?}
    D -- yes --> E{Daily limit left<br/>and Stars available?}
    E -- no --> W[Wait: limit or Stars] --> A
    E -- yes --> F[Best queued target]
    F --> G[Re-check gift:<br/>owner, sale status, value]
    G --> H{Still eligible and owner<br/>takes free messages?}
    H -- no --> A
    H -- yes --> I[sendGiftPurchaseOffer<br/>125 ★ · 12 h]
    I --> J[Schedule next offer<br/>spread across the day] --> A
    D -- no --> K{Queue below target?}
    K -- yes --> L[Check the next username's gifts<br/>catalog mode: a random gift] --> A
    K -- no --> A
```

A separate tracker reads offer status from Telegram's service messages and from gift ownership. It also lists bought gifts for sale when auto-sell is on, and records sales from Telegram's Star transactions. It runs whenever the account is connected.

## Requirements

| | |
|---|---|
| **Node.js** | 20 or newer (tested on 22) |
| **OS** | Windows x64, macOS, or Linux. TDLib ships prebuilt through `prebuilt-tdlib`. |
| **Telegram** | A user account with Stars, plus an `api_id` and `api_hash` from [my.telegram.org/apps](https://my.telegram.org/apps) |

## Quick start

```bash
git clone https://github.com/MrKanhan/telegram-gift-offer-bot.git
cd telegram-gift-offer-bot
npm install
npm start
```

Open **http://127.0.0.1:3000**, then:

1. **Sign up.** The first account becomes the administrator.
2. Open **Telegram accounts**. Add a label, phone number, `api_id` and `api_hash`, then click **Connect**.
3. Enter the login code (and your two-step verification password, if you have one) in the dashboard.
4. Open **Username targets** and import the usernames to check.
5. Click **Start engine**. It starts in dry run.

## First-run checklist

Complete these before turning dry run off.

- [ ] **Check the value units.** On **Collections**, run *Check gift* on a gift you know the value of (for example `DeskCalendar-1350`, which the Telegram app shows as ~$10). `interpreted_usd` must match. If it is off by 100×, adjust **Value units per USD**.
- [ ] **Check the minimum offer.** On the account card, compare *Telegram minimum offer* with your price. A red banner appears if your price is too low.
- [ ] **Check that gifts are visible.** Telegram may hide gift lists from a new login for about 7 days. Set **Canary username** to a profile you know shows gifts; checks pause until it does.
- [ ] **Review the targets.** Leave dry run on for a few hours, then review **Offers → Dry run** to confirm the targets are what you want.
- [ ] **Start small.** Set a conservative **Offers per day** (20–30) for the first live days.
- [ ] **Go live.** Turn off **Dry run** and save. You will be asked to confirm.

## Configuration

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `RUN_MODE` | `worker` | `worker`: one always-on process (pm2, VPS, desktop). `cron`: shared hosting, where a cron job does the background work. See [Deployment](#deployment). |
| `PORT` | `3000` | HTTP port. Passenger (cPanel) sets this itself. |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` only behind a TLS reverse proxy. |
| `DATA_DIR` | `%LOCALAPPDATA%\gift-offer-desk` on Windows, `./data` elsewhere | Database, session secret and TDLib sessions |
| `COOKIE_SECURE` | `0` | Set to `1` when served over HTTPS |
| `TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy (always on cPanel) |
| `CRON_MAX_SECONDS` | `240` | Cron mode only: how long one `src/cron.js` run may work before it exits |

Variables can be set in the environment or in a `.env` file in the project root (copy `.env.example`). Real environment variables take precedence over `.env`.

### Engine settings

Set per Telegram account under **Telegram accounts → Offer settings**.

| Setting | Default | Description |
|---|---|---|
| Dry run | **on** | Log targets without sending offers |
| Find targets by | Username targets | *Username targets*: profiles of imported usernames. *Random catalog gifts*: random gifts from enabled collections |
| Canary username | empty | Optional profile known to show gifts. Checks pause while Telegram shows it none |
| Auto-sell bought gifts | **off** | List gifts bought through accepted offers |
| Auto-sell discount | `10` % | Below the cheapest Stars listing of the same gift |
| Offer price | `125` | Stars per offer |
| Minimum gift value | `$25` | Telegram's value estimate for the gift |
| Offers per day | `120` | Spread evenly across the remaining day |
| Max offers per owner | `3` | Lifetime, per Telegram account |
| Offer lifetime | `12 h` | 6 / 12 / 24 / 36 / 48 / 72 |
| Re-offer cooldown | `72 h` | Per gift and per owner |
| Collection floor filter | `$20` | Catalog mode only: scan collections whose floor is at least this |
| USD per Star | `0.015` | Used for cost and profit figures only |
| Value units per USD | `100` | Scale of Telegram's `value_usd_amount` (100 = cents) |
| Lookup delay | `8 s` | Base delay between gift lookups (jittered) |
| Minimum gap | `45 s` | Minimum time between two offers |
| Skip paid-message owners | **on** | Never pay extra Stars to deliver an offer |

## Users, roles and permissions

- The **first signup** becomes `admin`. Later signups are `pending` until an admin approves them.
- Roles are presets. Admins can switch individual permissions on or off per user.

| Permission | Admin | Operator | Viewer |
|---|:-:|:-:|:-:|
| `dashboard.view`: dashboard and statistics | ✓ | ✓ | ✓ |
| `offers.view`: offer list | ✓ | ✓ | ✓ |
| `logs.view`: activity log | ✓ | ✓ | ✓ |
| `accounts.own`: add and connect own Telegram accounts | ✓ | ✓ | |
| `engine.control`: start and stop engines | ✓ | ✓ | |
| `settings.edit`: change offer settings | ✓ | ✓ | |
| `collections.manage`: sync and enable collections | ✓ | ✓ | |
| `targets.manage`: import usernames, list bought gifts for sale | ✓ | ✓ | |
| `accounts.all`: see and control every account | ✓ | | |
| `users.manage`: approve users, roles, permissions | ✓ | | |

Operators see their own Telegram accounts plus any shared with them. Sharing is either view-only or view and control.

## Deployment

The app runs in one of two modes. Both use the same code, database and dashboard.

| | **Worker mode** (`RUN_MODE=worker`, default) | **Cron mode** (`RUN_MODE=cron`) |
|---|---|---|
| Where | VPS, home server, desktop, any host where a Node process can stay up | cPanel / shared hosting (Passenger), where processes are stopped when idle |
| Background work | Inside the web process, continuously | `node src/cron.js`, started by a cron job every 5 minutes |
| Telegram connection | Stays open | Opened for each cron run and for dashboard actions, then closed |
| Offer pacing | To the second | To the cron interval (each run sends what is due, then exits) |
| Process manager | pm2 (`ecosystem.config.js`) | None; cPanel's *Setup Node.js App* plus *Cron Jobs* |

```mermaid
flowchart LR
  subgraph Worker mode
    P[pm2] --> S1[server.js<br/>dashboard + engine + TDLib]
  end
  subgraph Cron mode
    PS[Passenger] --> S2[app.js → server.js<br/>dashboard only]
    C[cron every 5 min] --> W[cron.js<br/>track · sync · scan · send]
    S2 <-->|SQLite locks| W
  end
```

In cron mode, the web app and the cron job coordinate through locks in SQLite. When you open a page that needs Telegram (Stars history, *Check gift*, connecting an account), the cron run hands the session over within a few seconds and picks up again on its next run.

### Worker mode with pm2

```bash
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup          # Linux: prints the command that restores pm2 after a reboot
```

On Windows, `pm2-windows-startup` restores it after a reboot. Engines that were running resume on their own. Without pm2, `npm start` runs the same thing in the foreground.

### Cron mode on cPanel shared hosting

Your host must offer **Setup Node.js App** (CloudLinux / Passenger) with Node 20 or newer, and **Cron Jobs**. TDLib is a native library, so the server must be Linux x64 or arm64.

1. **Upload the code.** Put the project in a folder *outside* `public_html`, for example `/home/USER/gift-offer-desk`. Upload with Git™ Version Control or File Manager; do not upload `node_modules`.
2. **Create the data folder** outside `public_html` as well, for example `/home/USER/gift-offer-data`.
3. **Create `.env`.** Copy `.env.example` to `.env` and set:
   ```ini
   RUN_MODE=cron
   DATA_DIR=/home/USER/gift-offer-data
   TRUST_PROXY=1
   COOKIE_SECURE=1
   ```
4. **Create the app.** In **Setup Node.js App → Create application**:
   - Node.js version: 20 or newer
   - Application mode: Production
   - Application root: `gift-offer-desk`
   - Application URL: the domain or subdomain you want
   - Application startup file: `app.js`

   Click **Create**, then **Run NPM Install**, then **Restart**.
5. **Add the cron job.** In **Cron Jobs**, add a job that runs every 5 minutes (`*/5 * * * *`). The *Setup Node.js App* page shows the path of the app's Node binary in the command it suggests for entering the virtual environment. Use that binary:
   ```bash
   cd /home/USER/gift-offer-desk && /home/USER/nodevenv/gift-offer-desk/22/bin/node src/cron.js >> /home/USER/gift-offer-data/cron.log 2>&1
   ```
6. **Open the site**, sign up (the first account becomes admin), connect your Telegram account and start the engine, as in [Quick start](#quick-start).

The **Overview** page shows *Last cron run*. If the cron job stops running for more than 20 minutes while an engine is on, a red banner on the dashboard says so.

**Shared hosting limits to know about:**

- **Memory.** TDLib needs about 150–300 MB per open session. If your plan's memory limit (LVE) is low, connect one Telegram account at a time.
- **Outbound connections.** Some hosts block outgoing connections on non-web ports. TDLib must reach Telegram's servers; if *Connect* times out, ask your host.
- **Cron frequency.** Some hosts allow cron jobs no more often than every 15 minutes. That still works: each run sends the offers that are due, so the daily total is unchanged, but offers arrive in small batches.
- **Run time.** If the host kills long-running cron processes, lower `CRON_MAX_SECONDS` (for example to `120`).
- **Login.** The login code step works from the dashboard as usual. It may take a few seconds longer while the cron run hands over the session.

### Expose to a team

Keep Node bound to `127.0.0.1` and put a TLS reverse proxy in front. Example Caddyfile:

```caddyfile
offers.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Then start with `COOKIE_SECURE=1 TRUST_PROXY=1`.

### Backups

Back up `DATA_DIR`. It holds the SQLite database and the TDLib session folders. **Do not** put it in a synced folder such as OneDrive or Dropbox: syncing a live database can corrupt it, and it would upload Telegram login keys.

## Project structure

```
gift-offer-desk/
├── app.js               # Startup file for cPanel / Passenger
├── ecosystem.config.js  # pm2 config (worker mode)
├── .env.example         # Environment template
├── src/
│   ├── server.js      # Express app, auth, roles, REST API, sessions
│   ├── cron.js        # Cron-mode worker: one bounded run, then exit
│   ├── manager.js     # TDLib sessions + engines per account (always-on or on demand)
│   ├── telegram.js    # TDLib client wrapper: login flow, flood control, Star balance
│   ├── engine.js      # Username checks, pacing, budget, sending, tracking, auto-sell
│   ├── gifts.js       # Gift eligibility, profile gifts, Stars floor, catalog sync
│   ├── lock.js        # Cross-process locks in SQLite (web app ↔ cron)
│   ├── config.js      # Permissions, role presets, default settings
│   ├── env.js         # .env loader and run mode
│   └── db.js          # SQLite schema and logging
├── public/
│   ├── index.html     # App shell
│   ├── app.js         # Dashboard (vanilla JS, no build step)
│   ├── app.css        # Telegram-style day/night theme
│   └── theme.js       # Applies theme before first paint
└── docs/screenshots/
```

## HTTP API

All endpoints are JSON and need a session cookie. Mutating requests must send `Content-Type: application/json`.

| Method | Path | Permission | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/signup` · `/login` · `/logout` | none | Authentication |
| `GET` | `/api/auth/me` | signed in | Current user and permission catalog |
| `GET` `PATCH` `DELETE` | `/api/users[/:id]` | `users.manage` | User administration |
| `GET` `POST` `DELETE` | `/api/accounts[/:id]` | `accounts.own` | Telegram accounts |
| `POST` | `/api/accounts/:id/connect` · `/auth` · `/disconnect` · `/logout` | `accounts.own` | Telegram login lifecycle |
| `PATCH` | `/api/accounts/:id/settings` | `settings.edit` | Engine settings |
| `POST` | `/api/accounts/:id/engine` | `engine.control` | `{ "action": "start" \| "stop" }` |
| `GET` | `/api/accounts/:id/transactions` | `dashboard.view` | Star transactions (cursor `offset`) |
| `GET` `DELETE` | `/api/accounts/:id/targets` | `dashboard.view` / `targets.manage` | Username targets (`status`, `q`, `limit`, `offset`); delete by status |
| `POST` | `/api/accounts/:id/targets/import` · `/requeue` | `targets.manage` | Import `{ "text": "..." }`; re-check by status |
| `GET` | `/api/holdings` | `dashboard.view` | Bought gifts and resale totals (`status`, `limit`, `offset`) |
| `POST` | `/api/holdings/:id/list` · `/keep` | `targets.manage` | List a bought gift now, or keep it |
| `GET` | `/api/stats` | `dashboard.view` | Totals, resale totals and daily series |
| `GET` | `/api/offers` | `offers.view` | Offers (`status`, `q`, `limit`, `offset`) |
| `GET` | `/api/logs` | `logs.view` | Activity log (`level`, `q`, `limit`, `offset`) |
| `GET` `POST` `PATCH` | `/api/collections[...]` | `collections.manage` | Collection catalog |
| `POST` | `/api/tools/gift` | `dashboard.view` | Inspect one gift as the engine sees it |

## Security

- Passwords are hashed with bcrypt (cost 12). Login and signup are rate-limited.
- Sessions are stored in SQLite. Cookies are `HttpOnly` and `SameSite=Strict`, and `Secure` when `COOKIE_SECURE=1`.
- Mutating API calls only accept JSON, which blocks cross-site form posts.
- A strict Content Security Policy (`script-src 'self'`) is set, along with `X-Frame-Options: DENY` and `nosniff`.
- The data directory is never served over HTTP. Phone numbers are masked in API responses, and `api_hash` is never returned.
- **TDLib session folders grant full access to the Telegram account.** Treat `DATA_DIR` as a secret.

## Risks and limitations

> [!WARNING]
> Sending large numbers of unsolicited offers from a personal account can get it **reported and limited by Telegram for spam**. Start with a low daily limit and raise it slowly.

- **Minimum offers.** Owners (or Telegram) may set a minimum offer price. Offers below it fail with `RESELL_STARS_TOO_FEW`, and that gift is never tried again. Watch the *Failed* count on the first live day.
- **Acceptance rate.** 125 Stars is about $2 for a gift worth $25 or more, so expect most offers to be declined.
- **Star holding.** Telegram does not document whether Stars are held while an offer is open. The engine measures this after its first live offer, and until then it reserves Stars itself.
- **Wallet-held gifts.** Gifts held in a TON wallet cannot receive in-app offers, so discovery uses the Telegram API rather than on-chain data.
- **Username lookups.** Telegram limits how many usernames one account can resolve. Large lists take days; lowering *Lookup delay* only causes longer flood waits.
- **Seed list.** The collection seed list contains well-known collection names. Names that don't exist are marked *not found* automatically, and new collections are discovered from Telegram.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `API_ID_INVALID` on connect | Wrong `api_id` or `api_hash`. Copy them again from my.telegram.org. |
| Engine shows **Rate limited** | Telegram flood wait. The engine pauses on its own. Raise *Lookup delay* if it keeps happening. |
| **Waiting for Stars** | Balance minus reserved Stars is below the price. Top up Stars; the engine resumes on its own. |
| **Price below minimum** banner | Telegram's `gift_resale_star_count_min` is above your price. |
| Every username shows **No gifts** | Telegram hides gift lists from a new login for about 7 days. Set a *Canary username*, wait, then click **Check "No gifts" again**. |
| Bought gift stays **Waiting** | Telegram blocks resale until the gift's resale date, shown in its note. It is listed automatically after that. |
| No targets found (catalog mode) | Lower *Collection floor filter*, enable more collections, or run *Sync all*. |
| Values look 100× off | Adjust *Value units per USD* (see the first-run checklist). |
| "the cron job has not run" banner | Cron mode: check the cron command path and `cron.log`. Run the command by hand over SSH to see errors. |
| "The background cron job is using this Telegram account" | Cron mode: a run is busy with that account. Try again in a few seconds. |
| Account shows **logged out** in cron mode | The Telegram session was revoked (for example from *Active sessions* in the app). Click **Connect** and log in again. |

## References

- [TDLib `sendGiftPurchaseOffer`](https://core.telegram.org/tdlib/docs/classtd_1_1td__api_1_1send_gift_purchase_offer.html)
- [TDLib `getUpgradedGiftValueInfo`](https://core.telegram.org/tdlib/docs/classtd_1_1td__api_1_1get_upgraded_gift_value_info.html)
- [`payments.sendStarGiftOffer`](https://core.telegram.org/method/payments.sendStarGiftOffer) · [`payments.resolveStarGiftOffer`](https://core.telegram.org/method/payments.resolveStarGiftOffer)
- [Telegram Gifts API](https://core.telegram.org/api/gifts)

---

<sub>Proprietary. All rights reserved. Not affiliated with Telegram.</sub>
