// balance.js — SINGLE SOURCE OF TRUTH for every tunable constant and table.
// Imported only by sim/* (and read-only by UI for display). No Three imports.
// All money is in dollars, all time inside the sim is in in-game MINUTES,
// the open day runs 09:00 -> 18:00 == 540 minutes mapped to timeOfDay 0..1.
//
// TEMPERATURE: every temp in this file (and the whole sim) is in CELSIUS. The UI
// converts to Fahrenheit for display only (see ui/format.js). Do NOT change the
// thresholds here to Fahrenheit — the demand/recipe math is calibrated in °C.

// ---- core scalars -------------------------------------------------------
export const GLASSES_PER_PITCHER = 8;
export const ICE_PER_GLASS = 1;          // serving ice per glass (inventory sink). Lowered 2->1 in
                                         // the 2026-06 balance pass: at 2 it was the dominant, INVISIBLE
                                         // ice drain (500 cubes ≈ 190 glasses). 1 keeps ice meaningful
                                         // while letting a bulk buy plausibly cover a busy day.
export const DAY_REAL_SECONDS = 120;     // wall-clock length of one open day at 1x speed
export const OPEN_MINUTES = 540;         // 9 business hours (09:00 -> 18:00)
export const OPEN_HOUR = 9;
export const FIXED_DT = 1 / 60;          // fixed sim step, seconds
export const START_CASH = 25;            // Normal-difficulty starting cash (DIFFICULTY overrides per mode)
export const WIN_NET_WORTH = 10000;      // Normal-difficulty win bar (DIFFICULTY overrides per mode)
export const STADIUM_WIN_DAYS = 5;       // Normal-difficulty profitable-Stadium-days needed (DIFFICULTY overrides)
export const UPGRADE_RESALE = 0.5;       // fraction of upgrade cost counted toward net worth

export const PRICE_ELASTICITY_K = 3.0;   // logistic steepness of price acceptance

// ---- difficulty ---------------------------------------------------------
// Three player-selected modes. Every field is a MULTIPLIER or OVERRIDE applied
// on top of the Normal base constants below, at a single, well-defined choke
// point each (see the consumer noted on each line). Normal is all-1.0 / base so
// "Normal" plays exactly as the base tables specify.
//
//   startCash      — GameState.setDifficulty(): cash you begin a fresh game with.
//   demandMult     — demand.nDay(): scales the whole day's expected customer count.
//   wtpMult        — demand.willingness(): scales how much the crowd will pay.
//   rentMult       — BusinessDay.open(): scales daily location rent.
//   meltMult       — BusinessDay.step(): scales the ice melt rate.
//   shelfLifeBonus — spoilage.applySpoilage(): extra days before lemons/sugar spoil.
//   winNetWorth    — BusinessDay._close(): net-worth bar for the win.
//   stadiumWinDays — BusinessDay._close(): profitable Stadium days needed for the win.
export const DIFFICULTY = {
  easy: {
    key: 'easy', label: 'Easy',
    blurb: 'Forgiving climb. Generous margins, cheap rent, gentle weather. Build the empire in ~20–30 days and recover from most mistakes.',
    startCash: 50, demandMult: 1.25, wtpMult: 1.12, rentMult: 0.65,
    meltMult: 0.6, shelfLifeBonus: 1, winNetWorth: 7000, stadiumWinDays: 3,
  },
  normal: {
    key: 'normal', label: 'Normal',
    blurb: 'A fair fight. Good decisions reliably compound into an empire in ~30–45 days, but bad weather or careless spending can still sink you.',
    startCash: 25, demandMult: 1.00, wtpMult: 1.00, rentMult: 1.00,
    meltMult: 1.0, shelfLifeBonus: 0, winNetWorth: 10000, stadiumWinDays: 5,
  },
  hard: {
    key: 'hard', label: 'Hard',
    blurb: 'For min-maxers. Thin margins, steep rent, punishing weather. The empire takes ~50–70 days of near-optimal play — expect to go broke learning.',
    startCash: 28, demandMult: 0.88, wtpMult: 0.95, rentMult: 1.20,
    meltMult: 1.25, shelfLifeBonus: 0, winNetWorth: 13000, stadiumWinDays: 6,
  },
};
export const DEFAULT_DIFFICULTY = 'normal';
// Resolve a (possibly bad/missing/mis-cased) difficulty key to a real DIFFICULTY
// entry, falling back to the default mode. Case-insensitive so a stray 'EASY'
// from any caller still lands on a valid entry rather than silently defaulting.
export const resolveDifficulty = (key) =>
  DIFFICULTY[String(key).toLowerCase()] ?? DIFFICULTY[DEFAULT_DIFFICULTY];

// ---- ingredients --------------------------------------------------------
export const UNIT_COST = { lemon: 0.20, sugar: 0.30, ice: 0.010, cup: 0.0094 };

// Each tier: { qty, price } -> effective unit cost = price/qty (cheaper in bulk).
export const BULK_TIERS = {
  lemon: [{ qty: 12, price: 4.80 }, { qty: 24, price: 7.20 }, { qty: 48, price: 9.60 }],
  sugar: [{ qty: 12, price: 4.80 }, { qty: 20, price: 7.00 }, { qty: 50, price: 15.00 }],
  ice:   [{ qty: 50, price: 1.00 }, { qty: 200, price: 3.00 }, { qty: 500, price: 5.00 }],
  cup:   [{ qty: 75, price: 1.00 }, { qty: 225, price: 2.35 }, { qty: 400, price: 3.75 }],
};

// Base storage caps. Raised in the 2026-06 pass (lemon/sugar 100->200/160, ice
// 500->1200, cup 1000->2000): at 100 lemons the stand was hard-capped at ~112
// glasses/day no matter the crowd, so high-traffic venues couldn't be exploited,
// extra ads/customers had nowhere to go, and every throughput upgrade looked
// worthless. ~228 glasses of base capacity lets Downtown/Old Square pay off on
// their own, while the Stand upgrades (3x/6x) unlock the volume a Stadium needs.
export const STORAGE_CAP = { lemon: 200, sugar: 160, ice: 1200, cup: 2000 };
export const SHELF_LIFE = { lemon: 2, sugar: 3 }; // days before spoilage (Mr. Fridge negates; difficulty adds a grace)

// ---- recipe -------------------------------------------------------------
export const RECIPE = {
  idealLemons: 7, idealSugar: 4,
  lemonMin: 1, lemonMax: 12,
  sugarMin: 1, sugarMax: 12,
  iceMin: 0,  iceMax: 12,
  default: { lemons: 7, sugar: 4, ice: 4 },
};
export const RECIPE_PENALTY = { lemon: 0.06, sugar: 0.07, ice: 0.05 };

// ---- throughput / service ----------------------------------------------
export const SERVE_BASE = 1.2;     // glasses/min served at the counter, before modifiers
export const BREW_TIME_BASE = 1.0; // minutes to mix a fresh pitcher (serving stalls)
// SERVICE_TIME_BASE — in-game MINUTES of service the FRONT customer needs at the
// counter before their sale completes, at serveRate==1 glass/min. The real per-
// customer dwell is serviceMinutes = SERVICE_TIME_BASE / serveRate, so a glass
// takes 1/serveRate minutes — i.e. serve-rate upgrades & a Cashier visibly speed
// the line. THROUGHPUT RECONCILIATION (2026-06-14 desync pass): this single-
// server dwell REPLACES the old abstract `serveCredit` budget as the throughput
// limiter. At SERVICE_TIME_BASE=1.0 the max glasses/day == OPEN_MINUTES*serveRate
// (=540*serveRate), byte-identical to the retired serveCredit cap (serveRate*dMin
// accumulated over the day), so the economy is unchanged at every serveRate while
// the model now decides each sale at counter-arrival time instead of instantly.
export const SERVICE_TIME_BASE = 1.0;
export const BASE_PATIENCE = 3;    // max tolerated queue length before a customer balks
// Raised 16 -> 24 in the desync pass: with upgrade-scaled patience the max line
// length can now exceed the old 16-rig pool (Stadium + clown + canopy + stand +
// PATIENCE upgrade ≈ 9 waiting, and the world also shows the in-service rig), and
// at 2x/4x the crowd turns over fast enough to need more simultaneous visible
// rigs. 24 comfortably covers the longest reachable line without starving.
export const MAX_VISIBLE_CUSTOMERS = 24;

// ---- ice melt -----------------------------------------------------------
// meltRate = ICE_MELT_BASE * meltMult * max(0,(temp-10)/10) cubes per in-game minute.
// Lowered 0.2 -> 0.08 in the 2026-06 balance pass. At 0.2 a 34°C day silently
// melted ~260 cubes over the day (bigger than the serving sink, and invisible);
// 0.08 makes melt a mild, legible hot-day tax (~100 cubes at 34°C, ~35 at 18°C)
// that the morning capacity readout and the report's "Melted ice" line explain.
// Ice stays use-it-or-lose-it (leftover is dumped at close) — the UI now shows
// exactly how far a stock goes so over-buying is a choice, not a surprise.
export const ICE_MELT_BASE = 0.08;

// ---- weather ------------------------------------------------------------
// weight = daily probability; trafficMult feeds demand; wtpMult feeds willingness-to-pay.
// RAIN/STORM softened slightly (0.45->0.55, 0.15->0.22) so a bad-weather day at a
// high-rent location is a painful dent, not an automatic catastrophe.
export const WEATHER = [
  { key: 'SUNNY_HOT', label: 'Sunny & Hot', glyph: '☀️', weight: 0.20, trafficMult: 1.40, wtpMult: 1.25, tempMin: 30, tempMax: 38 },
  { key: 'SUNNY',     label: 'Sunny',       glyph: '🌤️', weight: 0.30, trafficMult: 1.15, wtpMult: 1.10, tempMin: 22, tempMax: 30 },
  { key: 'CLOUDY',    label: 'Cloudy',      glyph: '☁️', weight: 0.25, trafficMult: 0.88, wtpMult: 0.92, tempMin: 16, tempMax: 24 },
  { key: 'RAIN',      label: 'Rain',        glyph: '🌧️', weight: 0.18, trafficMult: 0.55, wtpMult: 0.75, tempMin: 10, tempMax: 18 },
  { key: 'STORM',     label: 'Thunderstorm',glyph: '⛈️', weight: 0.07, trafficMult: 0.22, wtpMult: 0.60, tempMin: 8,  tempMax: 15 },
];
export const WEATHER_BY_KEY = Object.fromEntries(WEATHER.map(w => [w.key, w]));
export const STORM_WASHOUT_CHANCE = 0.05; // chance a storm day shuts the stand at noon

// ---- locations ----------------------------------------------------------
// 2026-06 rebalance: each tier is now a genuine step up in CROWD SIZE and
// WILLINGNESS-TO-PAY, which is what justifies the higher rent. Previously Old
// Square and Stadium had barely more traffic than Downtown but 2–3× the rent, so
// both LOST money on average (Stadium lost money on 40/40 test days) — making the
// "5 profitable Stadium days" win literally unreachable. Now Stadium is the
// biggest, thirstiest, highest-paying crowd (and the priciest, highest-variance
// venue), so it rewards the throughput upgrades + staff the win is meant to test.
export const LOCATIONS = [
  { key: 'suburbs',  label: 'Suburbs',   rent: 0,   baseTraffic: 110, wtpBase: 1.05, patienceBonus: 2, unlockNetWorth: 0,
    blurb: 'Your driveway. No rent, sleepy foot traffic, patient neighbours. Where every lemonade mogul starts.' },
  { key: 'downtown', label: 'Downtown',  rent: 25,  baseTraffic: 300, wtpBase: 1.70, patienceBonus: 0,  unlockNetWorth: 250,
    blurb: 'Office crowds on lunch breaks — lots of people who pay well, but impatient. Ads start paying off here.' },
  { key: 'oldsquare',label: 'Old Square',rent: 55,  baseTraffic: 520, wtpBase: 1.85, patienceBonus: 1,  unlockNetWorth: 1200,
    blurb: 'Tourists and market-goers strolling the plaza. Big, easygoing crowds with money to spend.' },
  { key: 'stadium',  label: 'Stadium',   rent: 110, baseTraffic: 820, wtpBase: 2.05, patienceBonus: 0,  unlockNetWorth: 4000,
    blurb: 'Game-day thirst at its peak: the largest, highest-paying crowd in town — but steep rent and zero patience. You NEED a cashier and a fast counter here, or the line walks. This is the big leagues where the win is decided.' },
];
export const LOCATION_BY_KEY = Object.fromEntries(LOCATIONS.map(l => [l.key, l]));
// Reputation a new location starts at after a move. Raised 20->40: at 20 both
// popularity (which drives demand) and satisfaction cratered on every move, so
// relocating to a better venue meant ~20 punishing rebuild days — players were
// effectively penalised for progressing. 40 keeps a move a real setback (you
// give up established word-of-mouth) without making the better location a trap.
export const RELOCATE_REP_FLOOR = 40;

// ---- advertising --------------------------------------------------------
// adFactor multiplies the day's expected customers; popBonus adds daily popularity.
// `desc` = what it is; `why` = when it's worth the daily cost (surfaced as a tooltip).
export const AD_TIERS = [
  { key: 'ad0', label: 'None',            cost: 0,  adFactor: 1.00, popBonus: 0,
    desc: 'No advertising — word of mouth only.',
    why: 'Free. Fine while you are tiny and can barely serve the crowd you already have.' },
  { key: 'ad1', label: 'Flyers',          cost: 3,  adFactor: 1.15, popBonus: 1,
    desc: 'Hand out flyers around the block (+15% customers, +1 popularity/day).',
    why: 'Cheap crowd boost. Pays for itself on almost any decent-weather day — a great first marketing buy.' },
  { key: 'ad2', label: 'Local Newspaper', cost: 8,  adFactor: 1.28, popBonus: 2,
    desc: 'A small ad in the local paper (+28% customers, +2 popularity/day).',
    why: 'Worth it once you can actually SERVE the extra crowd (Downtown and up). More volume = more profit only if the line keeps moving.' },
  { key: 'ad3', label: 'Radio Spot',      cost: 15, adFactor: 1.38, popBonus: 3,
    desc: 'A radio spot heard across town (+38% customers, +3 popularity/day).',
    why: 'For busy venues where your ceiling is foot traffic, not price. Make sure your counter can keep up first.' },
  { key: 'ad4', label: 'Radio + Social',  cost: 25, adFactor: 1.42, popBonus: 3,
    desc: 'Radio plus a social-media push (+42% customers, +3 popularity/day).',
    why: 'The biggest crowd magnet, and the priciest. Only earns its keep at the Stadium / Old Square with a fast, well-staffed counter.' },
];
export const AD_BY_KEY = Object.fromEntries(AD_TIERS.map(a => [a.key, a]));

// ---- upgrades -----------------------------------------------------------
// Structured effect flags interpreted by GameState.derived(). `desc` = what it
// does; `why` = the bottleneck it removes & when to buy it (surfaced as a tooltip).
export const UPGRADES = [
  { key: 'juicer1', label: 'High Output Citrus Juicer', cost: 49.99,  desc: 'Refill pitchers 30% faster.',                 brewTimeMult: 0.7,
    why: 'Pitchers refill quicker, so the counter stalls less during a rush. Helps once crowds outpace your mixing.' },
  { key: 'canopy',  label: 'ShadeMaker 3000 Canopy',    cost: 129.99, desc: '+1 patience; +10% appeal on hot days.',        patienceBonus: 1, hotTempFactorMult: 1.10,
    why: 'Customers wait a little longer before leaving, and hot days pull a bigger crowd. Steady all-round value.' },
  { key: 'queuerope', label: 'Velvet Queue Rope',        cost: 89.99,  desc: '+2 patience — a tidy roped line holds twice as many waiting customers.', patienceBonus: 2,
    why: 'A pure line-capacity lever: an organised queue lets MORE people wait instead of walking off as "Line too long". The cheapest way to grow the line before you can serve it faster — pairs with a Cashier/Register at busy venues.' },
  { key: 'juicer2', label: 'Miracle 9000 Power Juicer',  cost: 149.99, desc: 'Refill pitchers 60% faster (replaces Juicer).',brewTimeMult: 0.4,
    why: 'A big mixing-speed jump for high-volume venues. Replaces the basic juicer — no need to own both.' },
  { key: 'register',label: 'EZserve Cash Register',      cost: 249.99, desc: 'Serve ~66% faster. Biggest single throughput jump.', serveTimeMult: 0.6,
    why: 'The single best fix for "Line too long" walk-aways. Essential before the Stadium, where volume — not price — caps your profit.' },
  { key: 'fridge',  label: 'Mr. Fridge',                 cost: 249.99, desc: 'Lemons & sugar never spoil.',                  noSpoil: true,
    why: 'Stockpile lemons & sugar in bulk without losing them to spoilage. Pays off once you are buying ingredients by the crate.' },
  { key: 'iceomatic',label:'Ice-O-Matic Ice Dispenser',  cost: 399.99, desc: 'Ice never melts and carries overnight.',       noIceMelt: true,
    why: 'Ends melt loss AND lets leftover ice roll to tomorrow — buy ice in bulk and stop worrying about it. Best on hot, high-volume runs.' },
  { key: 'standClassic', label: 'Classic Stand',          cost: 449.99, desc: '3x storage, +0.75 serve/min, +1 patience.',  storageMult: 3, serveRateAdd: 0.75, patienceBonus: 1,
    why: 'Triple storage means fewer sell-outs and bigger bulk buys, plus a faster, more patient counter. A cornerstone mid-game investment.' },
  { key: 'standLemon',   label: 'Lemon Stand',            cost: 999.99, desc: '6x storage, +1.25 serve/min (supersedes Classic).', storageMult: 6, serveRateAdd: 1.25, patienceBonus: 1,
    why: 'Everything the Classic Stand does, doubled. Carries the enormous stock a Stadium day demands.' },
  { key: 'take2',   label: 'Take2 Lemonade Dispenser',   cost: 1599.99, desc: 'Fastest refill + serving available.',         brewTimeMult: 0.2, serveTimeMult: 0.5,
    why: 'Top-tier mixing and serving speed combined. The endgame throughput flex for sustained Stadium crowds.' },
];
export const UPGRADE_BY_KEY = Object.fromEntries(UPGRADES.map(u => [u.key, u]));

// Patience upgrades that GameState.derived() does NOT already fold into its
// `patience` formula. derived() hard-codes the three pre-existing patience-
// granting upgrades (canopy, standClassic, standLemon); any NEW patience lever
// added to UPGRADES above must be listed here so BusinessDay can add it ON TOP
// of d.patience WITHOUT double-counting the ones derived() already includes.
// (The desync-pass `queuerope` line-capacity lever is the first such upgrade.)
// This keeps the line-length lever in balance.js + BusinessDay — the files this
// pass owns — without reaching into GameState.derived().
const DERIVED_PATIENCE_UPGRADES = new Set(['canopy', 'standClassic', 'standLemon']);
// extraUpgradePatience(upgrades) — sum the patienceBonus of owned upgrades that
// derived() does not already count. `upgrades` is the GameState.upgrades Set.
export function extraUpgradePatience(upgrades) {
  let bonus = 0;
  for (const u of UPGRADES) {
    if (DERIVED_PATIENCE_UPGRADES.has(u.key)) continue;     // already in derived()
    if (u.patienceBonus && upgrades.has(u.key)) bonus += u.patienceBonus;
  }
  return bonus;
}

// ---- staff (daily wage paid regardless of sales) ------------------------
// `desc` = what it does; `why` = when hiring it turns lost customers into sales.
export const STAFF = {
  cashier: { key: 'cashier', label: 'Cashier', wage: 20, serveMult: 1.5,
    desc: 'A second pair of hands at the counter — serve 50% faster.',
    why: 'Hire when you see "Line too long" walk-aways: a faster counter turns that wasted crowd into cash. Best at busy spots (Downtown and up); a money-loser if your line is already short.' },
  clown:   { key: 'clown',   label: 'Clown',   wage: 15, patienceBonus: 1,
    desc: 'Entertains the queue — customers tolerate one extra person in line (+1 patience).',
    why: 'The cheap fix for "Line too long" losses in big crowds. Pair with a Cashier at the Stadium so the long line both moves faster AND waits longer.' },
};

// ---- news headlines (rolled daily) -------------------------------------
// trafficMult multiplies demand; patienceBonus adds queue tolerance; positive
// headlines are suppressed on storm days.
export const NEWS = [
  { key: 'quiet',       text: 'A quiet, ordinary day in town.',          weight: 30, trafficMult: 1.00, patienceBonus: 0,  positive: false },
  { key: 'heatwave',    text: 'Record heat wave grips the city!',        weight: 8,  trafficMult: 1.30, patienceBonus: 0,  positive: true },
  { key: 'festival',    text: 'A street festival draws big crowds!',     weight: 7,  trafficMult: 1.40, patienceBonus: 1,  positive: true },
  { key: 'schoolout',   text: 'Schools are out — kids everywhere.',      weight: 7,  trafficMult: 1.20, patienceBonus: 0,  positive: true },
  { key: 'feature',     text: 'Local news features your lemonade stand!',weight: 5,  trafficMult: 1.18, patienceBonus: 0,  positive: true },
  { key: 'parade',      text: 'A parade marches right past you!',        weight: 5,  trafficMult: 1.25, patienceBonus: 1,  positive: true },
  { key: 'flu',         text: 'Flu season — many stay home.',            weight: 7,  trafficMult: 0.78, patienceBonus: 0,  positive: false },
  { key: 'construction',text: 'Road construction blocks foot traffic.',  weight: 6,  trafficMult: 0.72, patienceBonus: -1, positive: false },
  { key: 'sleepy',      text: 'A sleepy, slow afternoon.',               weight: 8,  trafficMult: 0.88, patienceBonus: 0,  positive: false },
];

// ---- progression milestones --------------------------------------------
export const MILESTONES = [
  { netWorth: 250,   text: 'Downtown location unlocked!' },
  { netWorth: 1200,  text: 'Old Square location unlocked!' },
  { netWorth: 4000,  text: 'Stadium location unlocked!' },
  { netWorth: 10000, text: 'Five-figure net worth!' },
];

// leave-reason keys (also used by the report + feedback bubbles)
export const REASON = {
  OUT_OF_STOCK: 'OUT_OF_STOCK',
  LINE_TOO_LONG: 'LINE_TOO_LONG',
  TOO_PRICEY: 'TOO_PRICEY',
  BAD_RECIPE: 'BAD_RECIPE',
};
