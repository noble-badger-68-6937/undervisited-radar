// Undervisited Radar: rank the next Roblox breakout.
//
// Reads one snapshot from the input dir (env MAKEFUN_INPUT_DIR, default
// /input), a JSON object {"snapshot_date", "games": [...]}, and writes
// {"ranked": [ids]} to the output dir (env MAKEFUN_OUTPUT_DIR, default
// /output) as <id>.out. Only games under 25,000 total visits are eligible;
// at most 10 ids are emitted, most likely breakout first.
//
// Method: spike-cleaned daily visits, a Theil-Sen slope of log daily
// visits, and a logistic breakout model over level, slope, level x slope,
// favorites ratio, session length, headroom to 100k, spike-shape signals
// and the snapshot's platform drift. A 30-day geometric projection check
// re-weights each probability, low-quality games are halved, and the pick
// count maximises the expected official (nDCG-like) score under a Poisson
// model of the breakout count. On a week whose platform drift is below
// 0.01 the answer is the empty list: nothing is expected to break out.
//
// Node 22, zero dependencies, deterministic, offline.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Game = {
  id: string;
  name?: string;
  creator?: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

type Snapshot = { snapshot_date?: string; games: Game[] };

// ---------------------------------------------------------------------------
// Fitted logistic model (logistic regression on the 12 public practice
// snapshots; 68 breakouts among 2,325 eligible games). Feature order:
// [level, slope, level x slope, fav_ratio, session, headroom,
//  last_vs_peak, days_since_peak, drift, is_new].
// Quality signals are winsorized: favorites ratio caps at 0.10 and session
// length at 25 minutes, because beyond those points the linear model
// over-extrapolates on the practice data.
// ---------------------------------------------------------------------------
const MU = [
  4.550101650569952, 0.002342533258531776, 0.014871310820410828,
  0.05078885745850984, 13.410580645161302, 3.4534938403259487,
  0.7009949426089919, 5.707096774193548, 0.026070858627174138,
  0.14365591397849461,
];
const SD = [
  1.443035619543872, 0.057782627948752496, 0.2999087247891822,
  0.025647939545651966, 6.651694576430878, 1.3163214084674828,
  0.22850977451129123, 4.742103018033837, 0.02214089581969479,
  0.35074049147124814,
];
const W = [
  0.7964254576468198, 0.07732066149537006, 1.0885571755837962,
  0.5763990018320159, 0.36950445031181084, -0.2915437174886325,
  -0.09029053027779324, 0.03316672292012739, 0.7024346964607218,
  0.7010702471029393,
];
const INTERCEPT = -5.473038592111149;

const FAV_CAP = 0.1;
const SESSION_CAP = 25;
const PICK_THRESHOLD = 0.15;
const EMPTY_GATE_DRIFT = 0.01;
const MAX_PICKS = 10;
const BREAKOUT_TARGET = 100000;
const ELIGIBLE_BELOW = 25000;

// Rank weights of the official score: rank i (1-based) earns 1/log2(i+1).
const RANK_W = Array.from({ length: MAX_PICKS }, (_, i) => 1 / Math.log2(i + 2));

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Theil-Sen slope: median of all pairwise slopes (x strictly increasing).
function theilSen(x: number[], y: number[]): number {
  const slopes: number[] = [];
  for (let i = 0; i < x.length; i++) {
    for (let j = i + 1; j < x.length; j++) {
      if (x[j] !== x[i]) slopes.push((y[j] - y[i]) / (x[j] - x[i]));
    }
  }
  return median(slopes);
}

// A day more than 3x the median of the other days is a one-day spike:
// replace it with that median so a single viral day cannot fake growth.
function spikeClean(daily: number[]): number[] {
  const out = [...daily];
  for (let i = 0; i < daily.length; i++) {
    const others = daily.filter((_, j) => j !== i);
    const m = median(others);
    if (m > 0 && daily[i] > 3 * m) out[i] = m;
  }
  return out;
}

// Platform drift: Theil-Sen slope of log total daily visits across all
// games in the snapshot. Viral weeks drift up, dead weeks drift down.
// On the practice snapshots this separates no-breakout weeks (<= 0.001)
// from breakout weeks (>= 0.017).
function platformDrift(games: Game[]): number {
  if (games.length === 0) return 0;
  // Use the longest series present; a record missing daily_visits counts as zeros.
  const n = Math.max(0, ...games.map((g) => (Array.isArray(g.daily_visits) ? g.daily_visits.length : 0)));
  if (n < 2) return 0;
  const totals: number[] = [];
  for (let t = 0; t < n; t++) {
    let sum = 0;
    for (const g of games) sum += (Array.isArray(g.daily_visits) ? g.daily_visits[t] : undefined) ?? 0;
    totals.push(sum);
  }
  const xs = totals.map((_, i) => i);
  const ys = totals.map((v) => Math.log(Math.max(v, 1)));
  return theilSen(xs, ys);
}

type Scored = { id: string; p: number };

function scoreGame(g: Game, drift: number): Scored {
  const rawDaily = Array.isArray(g.daily_visits) ? g.daily_visits : [];
  const daily = spikeClean(rawDaily);
  const n = daily.length;
  const nzIdx: number[] = [];
  for (let i = 0; i < n; i++) if (daily[i] > 0) nzIdx.push(i);
  const isNew = nzIdx.length <= 5 ? 1 : 0;

  // Recent level: mean of the last three cleaned days.
  const tail = daily.slice(Math.max(0, n - 3));
  const base = tail.length > 0 ? tail.reduce((a, b) => a + b, 0) / tail.length : 0;
  const level = Math.log(base + 1);

  // Sustained growth: Theil-Sen slope of log daily visits over the days
  // with visits. Fewer than four such days gives no usable slope.
  let slope = 0;
  if (nzIdx.length >= 4) {
    const xs = nzIdx.map((_, k) => k);
    const ys = nzIdx.map((i) => Math.log(Math.max(daily[i], 1)));
    slope = theilSen(xs, ys);
  }
  // New launches are scored on level and quality, not their unreliable slope.
  const slopeModel = isNew ? 0 : slope;

  const peak = daily.length > 0 ? Math.max(...daily) : 0;
  const last = n > 0 ? daily[n - 1] : 0;
  const lastVsPeak = peak > 0 ? last / peak : 0;
  const daysSincePeak = peak > 0 ? n - 1 - daily.indexOf(peak) : 0;

  const visits = g.visits;
  const favorites = typeof g.favorites === "number" && Number.isFinite(g.favorites) ? g.favorites : 0;
  const sessionMin = typeof g.avg_session_min === "number" && Number.isFinite(g.avg_session_min) ? g.avg_session_min : 0;
  const favRaw = visits > 0 ? favorites / visits : 0;
  const fav = Math.min(favRaw, FAV_CAP);
  const session = Math.min(sessionMin, SESSION_CAP);
  const headroom = Math.log(BREAKOUT_TARGET / Math.max(visits, 1));

  const x = [
    level, slopeModel, level * slopeModel, fav, session, headroom,
    lastVsPeak, daysSincePeak, drift, isNew,
  ];
  let z = INTERCEPT;
  for (let i = 0; i < x.length; i++) z += W[i] * ((x[i] - MU[i]) / SD[i]);
  z = Math.max(-30, Math.min(30, z));
  let p = 1 / (1 + Math.exp(-z));

  // Low-quality games (few favorites AND short sessions) rarely sustain.
  if (favRaw < 0.025 && sessionMin < 8) p *= 0.5;

  // 30-day projection check: visits plus the recent daily level grown at
  // the fitted slope for 30 days. A game whose projection clears 100k is
  // far more likely to break out than one that merely grows fast from a
  // tiny base. New launches use half their slope: their slope is noisy.
  let s = isNew ? 0.5 * slope : slope;
  s = Math.max(-0.2, Math.min(0.35, s));
  let growthSum = 30;
  if (Math.abs(s) > 1e-9) {
    growthSum = 0;
    for (let t = 1; t <= 30; t++) growthSum += (1 + s) ** t;
  }
  const proj = visits + base * growthSum;
  const lo = isNew ? 0.7 : 0.5;
  const hi = isNew ? 1.3 : 2.0;
  const mult = Math.max(lo, Math.min(hi, proj / BREAKOUT_TARGET));
  p *= mult;

  return { id: g.id, p };
}

function rankSnapshot(snap: Snapshot): string[] {
  const games = snap.games ?? [];
  const drift = platformDrift(games);
  // Dead week: nothing is expected to break out, so say so.
  if (drift < EMPTY_GATE_DRIFT) return [];

  const eligible = games.filter((g) => g.visits < ELIGIBLE_BELOW);
  const scored = eligible.map((g) => scoreGame(g, drift));
  // Most likely first; id breaks ties so the output is deterministic.
  scored.sort((a, b) => b.p - a.p || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Expected number of breakouts (Poisson mean) sets the denominator of
  // the expected official score; pick the count that maximises it, among
  // candidates whose probability clears the threshold.
  const expected = scored.reduce((acc, s) => acc + s.p, 0);
  const m = Math.max(1, Math.min(MAX_PICKS, Math.round(expected)));
  let bestK = 0;
  let bestVal = 0;
  const kMax = Math.min(MAX_PICKS, scored.length);
  for (let k = 1; k <= kMax; k++) {
    if (scored[k - 1].p < PICK_THRESHOLD) break;
    let num = 0;
    for (let i = 0; i < k; i++) num += scored[i].p * RANK_W[i];
    let den = 0;
    for (let i = 0; i < Math.max(k, m); i++) den += RANK_W[i];
    const val = num / den;
    if (val > bestVal) {
      bestVal = val;
      bestK = k;
    }
  }
  return scored.slice(0, bestK).map((s) => s.id);
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });
  for (const name of readdirSync(inputDir)) {
    if (!name.endsWith(".in")) continue;
    const id = name.slice(0, -".in".length);
    try {
      const snap = JSON.parse(readFileSync(join(inputDir, name), "utf-8")) as Snapshot;
      const ranked = rankSnapshot(snap);
      writeFileSync(join(outputDir, `${id}.out`), JSON.stringify({ ranked }) + "\n", "utf-8");
    } catch (err) {
      // A malformed snapshot must not take the whole run down: emit a
      // valid (empty) answer for it and keep going.
      console.error(`failed to rank ${name}: ${err instanceof Error ? err.message : err}`);
      writeFileSync(join(outputDir, `${id}.out`), JSON.stringify({ ranked: [] }) + "\n", "utf-8");
    }
  }
}

main();
