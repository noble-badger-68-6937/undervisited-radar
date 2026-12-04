[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/noble-badger-68-6937/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/noble-badger-68-6937/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

# Undervisited Radar

A program that reads one snapshot of Roblox game records and ranks the
under-25,000-visit games most likely to pass 100,000 visits within the next
30 days. Single file, no dependencies, Node.js 22.

## Approach

Fitted on the 12 public practice snapshots (68 breakouts among 2,325
eligible games):

- **Spike cleaning.** A day more than 3× the median of the other days is a
  one-day spike, replaced by that median, so spikes do not masquerade as
  growth.
- **Sustained growth.** A Theil–Sen slope on the log of the cleaned daily
  counts (robust to noise and leftover spikes), with the current level taken
  as the mean of the last three cleaned days.
- **Logistic score.** One small logistic model over level, slope,
  level × slope, favorites ratio, session length, the headroom still needed
  to reach 100,000 visits, and spike-shape signals (last day vs the week's
  peak, days since the peak, last-day jump), plus the week's platform drift.
  New launches (few days of history) are scored on level and quality only:
  their early growth does not persist. Low-quality games (favorites ratio
  under 0.025 and sessions under 8 minutes) have their score halved.
- **Week type.** When the platform's established games shrank on average
  (mean log growth under 0.01), no game broke out in any practice snapshot,
  so the answer is the empty list — a wrong pick on a no-breakout week
  scores 0.
- **How many to list.** The top games above 0.15 probability are emitted,
  with the count chosen to maximise the expected official score under a
  Poisson model for the number of breakouts (at most 10, likeliest first).

## Practice results

Checked with the kit checker (`node examples/reference/checker/pack/main.ts`),
bar 0.4 for the practice snapshots, bar 1 for the brief's example:

| case | score | | case | score |
| ---- | ----- | | ---- | ----- |
| ex1  | 1.00  | | p07  | 0.51  |
| p01  | 0.39  | | p08  | 0.78  |
| p02  | 0.39  | | p09  | 0.54  |
| p03  | 0.77  | | p10  | 1.00 (empty) |
| p04  | 0.51  | | p11  | 1.00 (empty) |
| p05  | 0.64  | | p12  | 1.00 (empty) |
| p06  | 0.60  | | | |

11 of 13 pass at bar 0.4 (the two misses, p01 and p02, score 0.39); all
three no-breakout weeks correctly return an empty list.

## Run locally

```sh
# one snapshot in, one answer out (defaults are /input and /output)
MAKEFUN_INPUT_DIR=./in MAKEFUN_OUTPUT_DIR=./out node main.ts

# or pass the files directly
node main.ts /input/p01.in /output/p01.out
```

The program reads the single `.in` file from the input directory and writes
`{"ranked": [...]}` to the matching `.out` file. Deterministic and offline;
about 0.2 s per snapshot.
