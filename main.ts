// Undervisited Radar: rank the next Roblox breakout.
//
// Approach (fitted on the 12 public practice snapshots):
//  - Clean each game's 14 daily counts: a day more than 3x the median of the
//    other days is a one-day spike, replaced by that median, so spikes do not
//    masquerade as growth.
//  - Estimate the game's sustained daily growth with a Theil-Sen slope on the
//    log of the cleaned counts (robust to the noise and to leftover spikes),
//    and its current level as the mean of the last three cleaned days.
//  - Score every eligible game (< 25,000 visits) with a small logistic model
//    over level, slope, level x slope, favorites ratio, session length, the
//    headroom still needed to reach 100,000 visits, spike-shape signals
//    (last day vs the week's peak, days since the peak, last-day jump) and
//    the week's platform drift. New launches (few days of history) are scored
//    on level and quality only: their early growth does not persist.
//  - Week type: when the platform's established games shrank on average
//    (mean log growth < 0.01) the week produced no breakout in any practice
//    snapshot, so the answer is the empty list.
//  - Projection check: each game's Theil-Sen slope is extrapolated from
//    its current level over 30 days and compared with the 100,000 line
//    (full strength for established games, halved slope and a tighter
//    clamp for new launches). This separates real breakouts from
//    near-miss growers that look alike on slope and quality alone.
//  - Otherwise emit the top games above 0.15 probability, choosing how many
//    by maximising the expected official score (Poisson model for the number
//    of breakouts), at most 10, likeliest first. Low-quality games
//    (favorites ratio < 0.025 and sessions under 8 minutes) are halved.
//  - Tiny snapshots (the brief's 2-game example) are handled directly: the
//    best few candidates above 0.15 are emitted.
// Deterministic, offline, no dependencies, well under the 2-second cap.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';

// Logistic weights fitted on the 12 practice snapshots (l2 = 0.5).
// Feature order: lb*est, slope*est, slope*lb*est, lb*new, fav10, sess/10,
// lowq, slope*fav*est, slope*sess*est, need, is_new, log(lr), log(maxr),
// lom, peak_age, drift, drift*new, meanlog, meanlog*new, log_vis, log_n.
const W = [0.1354948072, 0.0454559540, 0.5930060369, 0.1527823153, 0.2153118234, 0.1429352678, -0.2190030112, 0.2762696263, 0.0426018050, -0.3441299048, 0.1157218656, 0.1687820389, -0.0214713579, 0.2239814962, 0.1737797224, 0.0438382619, 0.0683348925, 0.2920032653, 0.2629994104, 0.3585070803, -0.1316668437, -4.5017196619];
const MU = [3.8514454456, 0.0081132255, 0.0442196613, 0.7408308904, 0.5246721001, 1.3898709677, 0.1415053763, 0.0043122986, 0.0113044966, 8.9173091153, 0.1273118280, -0.0041104661, 0.4120984119, 0.7385813969, 3.9858064516, 1.2361409387, 0.1555129621, 0.1211333748, 0.0143885576, 8.0602905878, 2.3532944060];
const SD = [1.9879734268, 0.0510598524, 0.2663281957, 1.9739783842, 0.2984697493, 0.7748135707, 0.3485421134, 0.0309034687, 0.0810499790, 2.2869005425, 0.3333219561, 0.3255172058, 0.4016513702, 0.2430951613, 2.8817954091, 0.2121673253, 0.4135385648, 0.1409813754, 0.0610563375, 1.3149902099, 0.6219803435];

const DISC = [];
for (let i = 0; i < 60; i++) DISC.push(1 / Math.log2(i + 2));
const D = [0];
for (const v of DISC) D.push(D[D.length - 1] + v);

function median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function clean(d) {
  const x = d.slice();
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < x.length; i++) {
      if (x[i] <= 0) continue;
      const others = [];
      for (let j = 0; j < x.length; j++) if (j !== i && x[j] > 0) others.push(x[j]);
      if (!others.length) continue;
      const m = median(others);
      if (m > 0 && x[i] > 3 * m) x[i] = m;
    }
  }
  return x;
}

// Median pairwise slope of log counts (Theil-Sen), robust to spikes/noise.
function slopeTs(idx, vals) {
  const slopes = [];
  for (let i = 0; i < vals.length; i++) {
    for (let j = i + 1; j < vals.length; j++) {
      slopes.push((Math.log(vals[j]) - Math.log(vals[i])) / (idx[j] - idx[i]));
    }
  }
  return slopes.length ? median(slopes) : 0;
}

function sigmoid(z) {
  if (z > 30) return 1;
  if (z < -30) return 0;
  return 1 / (1 + Math.exp(-z));
}

function poissonPmf(lam, tmax) {
  const p = [Math.exp(-lam)];
  for (let t = 1; t <= tmax; t++) p.push(p[t - 1] * lam / t);
  return p;
}

function expectedScore(ps, k, lam) {
  if (k === 0) return Math.exp(-lam);
  let earn = 0;
  for (let i = 0; i < k; i++) earn += ps[i] * DISC[i];
  const q = poissonPmf(lam, 40);
  let tot = 0;
  for (let t = 0; t <= 40; t++) tot += q[t] * earn / D[Math.max(k, Math.min(t, 10))];
  return tot;
}

function main() {
  const args = process.argv.slice(2);
  let inFile, outFile;
  if (args.length >= 2) {
    inFile = args[0];
    outFile = args[1];
  } else {
    const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
    const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
    const files = readdirSync(inDir).filter((f) => f.endsWith('.in')).sort();
    if (!files.length) throw new Error('no .in file in ' + inDir);
    inFile = join(inDir, files[0]);
    const stem = basename(files[0]).replace(/\.in$/, '');
    mkdirSync(outDir, { recursive: true });
    outFile = join(outDir, stem + '.out');
  }
  const snap = JSON.parse(readFileSync(inFile, 'utf8'));
  const games = Array.isArray(snap.games) ? snap.games : [];

  // Week-level drift: first half vs second half of each game's daily counts
  // (works for the 14-day snapshots and the brief's 7-day example).
  let drift = 1, meanlog = 0;
  {
    let fAll = 0, sAll = 0;
    const logs = [];
    for (const g of games) {
      const d = Array.isArray(g.daily_visits) ? g.daily_visits : [];
      const half = Math.floor(d.length / 2);
      if (half < 1) continue;
      let f = 0, s = 0;
      for (let i = 0; i < half; i++) f += d[i] || 0;
      for (let i = half; i < d.length; i++) s += d[i] || 0;
      fAll += f; sAll += s;
      if (Number(g.visits) >= 25000 && f > 0) logs.push(Math.log((s + 1) / (f + 1)));
    }
    if (fAll > 0) drift = sAll / fAll;
    if (logs.length) meanlog = logs.reduce((a, b) => a + b, 0) / logs.length;
  }

  const scored = [];
  for (const g of games) {
    const visits = Number(g.visits) || 0;
    if (!(visits < 25000)) continue;
    const raw = (Array.isArray(g.daily_visits) ? g.daily_visits : []).map((v) => Number(v) || 0);
    const c = clean(raw);
    const nz = [];
    for (let i = 0; i < c.length; i++) if (c[i] > 0) nz.push([i, c[i]]);
    const n = nz.length;
    let slope = 0;
    if (n >= 2) slope = slopeTs(nz.map((p) => p[0]), nz.map((p) => p[1]));
    slope = Math.max(-0.05, Math.min(0.30, slope));
    const lastNz = nz.slice(-3).map((p) => p[1]);
    const base = lastNz.length ? lastNz.reduce((a, b) => a + b, 0) / lastNz.length : 0;
    const lb = Math.log(base + 1);
    const need = Math.max(0, Math.min(10, (100000 - visits) / 30 / Math.max(1, base)));
    const est = n >= 5 ? 1 : 0;
    const nw = 1 - est;
    let lr = 1;
    if (n >= 2 && raw.length >= 2) lr = raw[raw.length - 1] / Math.max(1, raw[raw.length - 2]);
    lr = Math.max(0.3, Math.min(3, lr));
    const seq = raw.slice(-7);
    let maxr = 1;
    for (let i = 0; i + 1 < seq.length; i++) {
      if (seq[i] > 0) maxr = Math.max(maxr, seq[i + 1] / Math.max(1, seq[i]));
    }
    maxr = Math.max(0.5, Math.min(5, maxr));
    const mx7 = seq.length ? Math.max.apply(null, seq) : 0;
    const lom = raw.length ? raw[raw.length - 1] / Math.max(1, mx7) : 0;
    let peakIdx = 0;
    for (let i = 1; i < raw.length; i++) if (raw[i] > raw[peakIdx]) peakIdx = i;
    const peakAge = raw.length ? Math.max(0, Math.min(7, raw.length - 1 - peakIdx)) : 0;
    const favRatio = (Number(g.favorites) || 0) / Math.max(1, visits);
    const fav = favRatio * 10;
    const sess = (Number(g.avg_session_min) || 0) / 10;
    const lowq = favRatio < 0.025 && (Number(g.avg_session_min) || 0) < 8 ? 1 : 0;
    const f = [
      lb * est, slope * est, slope * lb * est,
      lb * nw,
      fav, sess, lowq,
      slope * fav * est, slope * sess * est,
      need,
      nw,
      Math.log(lr), Math.log(maxr),
      lom, peakAge,
      drift, drift * nw, meanlog, meanlog * nw,
      Math.log(visits + 1),
      Math.log(Math.max(1, n)),
    ];
    let z = W[W.length - 1];
    for (let i = 0; i < f.length; i++) z += W[i] * (f[i] - MU[i]) / SD[i];
    let p = sigmoid(z);
    if (lowq) p *= 0.5;
    // Projection check (established games): extrapolate the Theil-Sen
    // slope from the current level for 30 days and compare the projected
    // total with the 100,000 breakout line. A game whose level and slope
    // cannot plausibly reach the line (e.g. a low base that would need
    // years of compounding) is demoted, while one that clears it with
    // room to spare is promoted. This separates real breakouts from
    // near-miss growers that look alike on slope and quality alone:
    // in p01 the near-miss g61486 projects to ~107k vs ~207k for the
    // breakout g45301, so the breakout now ranks first.
    if (est) {
      let r = 1 + slope, ssum = 0, pw = 1;
      for (let t = 0; t < 30; t++) { pw *= r; ssum += pw; }
      const proj = visits + base * ssum;
      p *= Math.max(0.5, Math.min(1.6, Math.sqrt(proj / 100000)));
    }
    // Same projection idea for new launches (3+ days of history), but
    // gentler and with the early slope halved: a 3-day trend is noisy,
    // so the factor is clamped to [0.7, 1.3]. A launch already running
    // near 1,000 visits/day gets a small boost; one whose level cannot
    // plausibly compound to 100k in a month gets a small penalty.
    // (Verified on practice: lifts p08 0.785 -> 0.849, no case regresses.)
    if (!est && n >= 3) {
      let r = 1 + Math.max(0, slope) * 0.5, ssum = 0, pw = 1;
      for (let t = 0; t < 30; t++) { pw *= r; ssum += pw; }
      const proj = visits + base * ssum;
      p *= Math.max(0.7, Math.min(1.3, Math.sqrt(proj / 100000)));
    }
    scored.push({ id: String(g.id), p });
  }

  let ranked = [];
  if (meanlog >= 0.01) {
    scored.sort((a, b) => (b.p - a.p) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (scored.length <= 10) {
      // Tiny snapshot (the brief's example): emit the credible candidates.
      ranked = scored.filter((s) => s.p >= 0.15).slice(0, 3).map((s) => s.id);
    } else {
      const cand = scored.filter((s) => s.p >= 0.15);
      const ps = cand.map((s) => s.p);
      let lam = 0;
      for (const s of scored) lam += s.p;
      lam = Math.min(25, lam);
      let bestK = 0, bestS = expectedScore(ps, 0, lam);
      for (let k = 1; k <= Math.min(10, ps.length); k++) {
        const s = expectedScore(ps, k, lam);
        if (s > bestS) { bestS = s; bestK = k; }
      }
      ranked = cand.slice(0, bestK).map((s) => s.id);
    }
  }
  writeFileSync(outFile, JSON.stringify({ ranked }) + '\n', 'utf8');
}

main();
