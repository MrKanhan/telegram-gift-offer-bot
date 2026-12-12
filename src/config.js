'use strict';

// ---- Permissions -----------------------------------------------------------
const PERMISSIONS = {
  'dashboard.view':     'See the dashboard and statistics',
  'offers.view':        'See the offer list',
  'logs.view':          'See activity logs',
  'accounts.own':       'Add and connect their own Telegram accounts',
  'engine.control':     'Start and stop the offer engine',
  'settings.edit':      'Change offer settings (price, limits, dry run)',
  'collections.manage': 'Sync, add and enable gift collections',
  'targets.manage':     'Import and manage username targets, list bought gifts for sale',
  'accounts.all':       'See and control every Telegram account',
  'users.manage':       'Approve users, change roles and permissions',
};

const ROLE_PRESETS = {
  admin: Object.keys(PERMISSIONS),
  operator: ['dashboard.view', 'offers.view', 'logs.view', 'accounts.own', 'engine.control', 'settings.edit', 'collections.manage', 'targets.manage'],
  viewer: ['dashboard.view', 'offers.view', 'logs.view'],
};

// ---- Per-account engine settings ------------------------------------------
const ALLOWED_DURATIONS_H = [6, 12, 24, 36, 48, 72];

const DEFAULT_SETTINGS = {
  dryRun: true,              // log "would offer" without sending anything
  priceStars: 125,           // fixed offer price per gift
  minValueUsd: 25,           // only gifts Telegram values at >= this
  dailyLimit: 120,           // offers per day, spread across the day
  maxOffersPerOwner: 3,      // lifetime offers per gift owner
  offerDurationHours: 12,    // offer lifetime shown to the owner
  regiftCooldownHours: 72,   // wait before re-offering the same gift
  starUsdRate: 0.015,        // USD per Star, used for profit maths
  valueUnitsPerUsd: 100,     // value_usd_amount units per 1 USD (100 = cents)
  collectionFloorMinUsd: 20, // only scan collections whose floor is >= this
  scanDelaySec: 8,           // base delay between gift lookups
  checkWorkers: 6,           // "Check on Telegram": usernames checked at the same time
  minGapSec: 45,             // minimum gap between two offers
  skipPaidMessageUsers: true,
  discovery: 'targets',      // targets: check imported usernames' profiles · catalog: random gifts by name
  canaryUsername: '',        // optional: a profile known to show gifts; checks pause while it shows none
  saveCatalogOwners: true,   // catalog mode: save the usernames of gift owners it sees to Username targets
  autoRelist: false,         // list gifts bought through accepted offers for sale
  relistDiscountPct: 10,     // list price = cheapest Stars listing of the same gift − this %
  autoRelistSince: 0,        // set by the server when autoRelist is turned on (older buys are left alone)
};

/** Telegram usernames: 4–32 characters, letters, digits and underscores, starting with a letter. */
const USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/i;

/**
 * Parse pasted text or a .txt file: one username per line, or separated by
 * commas, semicolons or spaces; "@name", "name" and t.me/name links all work.
 * Returns { valid: [lowercase, de-duplicated], invalid: [...], duplicates }.
 */
function parseUsernames(text) {
  const seen = new Set(); const valid = []; const invalid = []; let duplicates = 0;
  for (let raw of String(text || '').split(/[\s,;]+/)) {
    raw = raw.trim().replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '').replace(/^@+/, '').replace(/[/?#].*$/, '');
    if (!raw) continue;
    if (!USERNAME_RE.test(raw)) { if (invalid.length < 1e5) invalid.push(raw); continue; }
    const u = raw.toLowerCase();
    if (seen.has(u)) { duplicates++; continue; }
    seen.add(u); valid.push(u);
  }
  return { valid, invalid, duplicates };
}

const num = (v, min, max, def) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
};

function normalizeSettings(input = {}, base = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...base };
  const i = input || {};
  if ('dryRun' in i) s.dryRun = Boolean(i.dryRun);
  if ('skipPaidMessageUsers' in i) s.skipPaidMessageUsers = Boolean(i.skipPaidMessageUsers);
  if ('priceStars' in i) s.priceStars = Math.round(num(i.priceStars, 1, 100000, s.priceStars));
  if ('minValueUsd' in i) s.minValueUsd = num(i.minValueUsd, 0, 1e7, s.minValueUsd);
  if ('dailyLimit' in i) s.dailyLimit = Math.round(num(i.dailyLimit, 0, 1000, s.dailyLimit));
  if ('maxOffersPerOwner' in i) s.maxOffersPerOwner = Math.round(num(i.maxOffersPerOwner, 1, 50, s.maxOffersPerOwner));
  if ('offerDurationHours' in i) {
    const h = Number(i.offerDurationHours);
    s.offerDurationHours = ALLOWED_DURATIONS_H.includes(h) ? h : s.offerDurationHours;
  }
  if ('regiftCooldownHours' in i) s.regiftCooldownHours = num(i.regiftCooldownHours, 0, 24 * 365, s.regiftCooldownHours);
  if ('starUsdRate' in i) s.starUsdRate = num(i.starUsdRate, 0, 1, s.starUsdRate);
  if ('valueUnitsPerUsd' in i) s.valueUnitsPerUsd = num(i.valueUnitsPerUsd, 1, 1e9, s.valueUnitsPerUsd);
  if ('collectionFloorMinUsd' in i) s.collectionFloorMinUsd = num(i.collectionFloorMinUsd, 0, 1e7, s.collectionFloorMinUsd);
  if ('scanDelaySec' in i) s.scanDelaySec = num(i.scanDelaySec, 1, 600, s.scanDelaySec);
  if ('checkWorkers' in i) s.checkWorkers = Math.round(num(i.checkWorkers, 1, 20, s.checkWorkers));
  if ('minGapSec' in i) s.minGapSec = num(i.minGapSec, 5, 3600, s.minGapSec);
  if ('discovery' in i) s.discovery = ['targets', 'catalog'].includes(i.discovery) ? i.discovery : s.discovery;
  if ('canaryUsername' in i) {
    const c = String(i.canaryUsername || '').trim().replace(/^@+/, '').toLowerCase();
    s.canaryUsername = USERNAME_RE.test(c) ? c : '';
  }
  if ('autoRelist' in i) s.autoRelist = Boolean(i.autoRelist);
  if ('saveCatalogOwners' in i) s.saveCatalogOwners = Boolean(i.saveCatalogOwners);
  if ('relistDiscountPct' in i) s.relistDiscountPct = num(i.relistDiscountPct, 0, 90, s.relistDiscountPct);
  // Stored settings carry autoRelistSince; the settings API strips it from requests (server-managed).
  if ('autoRelistSince' in i) s.autoRelistSince = num(i.autoRelistSince, 0, 1e15, s.autoRelistSince);
  return s;
}

// Collections tried on the first sync. Names that don't exist are marked
// invalid and skipped; new collections are also discovered from Telegram.
const SEED_COLLECTIONS = [
  'PlushPepe', 'DurovsCap', 'PreciousPeach', 'HeartLocket', 'SignetRing', 'LootBag',
  'SwissWatch', 'GenieLamp', 'IonGem', 'MiniOscar', 'AstralShard', 'NailBracelet',
  'ScaredCat', 'MagicPotion', 'KissedFrog', 'VoodooDoll', 'TopHat', 'LowRider',
  'RecordPlayer', 'SharpTongue', 'BondedRing', 'EternalRose', 'ElectricSkull',
  'PerfumeBottle', 'VintageCigar', 'TrappedHeart', 'SkullFlower', 'DiamondRing',
  'LoveCandle', 'MadPumpkin', 'CrystalBall', 'FlyingBroom', 'HexPot', 'EvilEye',
  'SleighBell', 'SnowGlobe', 'ToyBear', 'NekoHelmet', 'GemSignet', 'MightyArm',
  'ArtisanBrick', 'HeroicHelmet', 'BerryBox', 'BunnyMuffin', 'BDayCandle',
  'DeskCalendar', 'JesterHat', 'HomemadeCake', 'LolPop', 'HypnoLollipop',
  'SpicedWine', 'JellyBunny', 'SantaHat', 'SnowMittens', 'StarNotepad',
  'LunarSnake', 'PetSnake', 'SnakeBox', 'WitchHat', 'SpyAgaric', 'TamaGadget',
  'JingleBells', 'WinterWreath', 'GingerCookie', 'CookieHeart', 'PartySparkler',
  'XmasStocking', 'HangingStar', 'CandyCane', 'EasterEgg', 'LightSword',
  'RestlessJar', 'InstantRamen', 'JackInTheBox',
];

module.exports = {
  PERMISSIONS, ROLE_PRESETS, DEFAULT_SETTINGS, ALLOWED_DURATIONS_H,
  normalizeSettings, SEED_COLLECTIONS, USERNAME_RE, parseUsernames,
};
