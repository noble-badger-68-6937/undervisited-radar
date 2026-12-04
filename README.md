[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/noble-badger-68-6937/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/noble-badger-68-6937/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

# Undervisited Radar

A program that reads a snapshot of Roblox game records and ranks the games
under 25,000 total visits most likely to pass 100,000 visits within the
next 30 days. Single file, Node 22, zero dependencies, deterministic and
offline.

## How it works

1. **Spike cleaning.** Any daily-visits count more than 3x the median of the
   other days is replaced by that median, so a single viral day cannot fake
   growth.
2. **Sustained growth.** The Theil–Sen slope of log daily visits over the
   days with visits. New launches (five or fewer days with visits) are
   scored on level and quality instead — their slope is unreliable.
3. **Logistic breakout model.** Fitted by logistic regression on the 12
   public practice snapshots (68 breakouts among 2,325 eligible games) over
   recent level, slope, level × slope, favorites ratio (capped at 0.10),
   session length (capped at 25 min), headroom to 100k, spike-shape signals
   (last day vs weekly peak, days since peak) and the snapshot's platform
   drift.
4. **Low-quality penalty.** Games with a favorites ratio below 0.025 *and*
   an average session under 8 minutes have their probability halved.
5. **30-day projection check.** Visits plus the recent daily level grown at
   the fitted slope for 30 days; the probability is multiplied by the
   projection's ratio to 100k (clamped to [0.5, 2.0], or [0.7, 1.3] for new
   launches at half slope). This separates genuine growers from near-miss
   growers that plateau just short of 100k.
6. **Pick count.** The expected number of breakouts (Poisson mean of the
   probabilities) sets the denominator of the expected official score; the
   program emits the count (at most 10, each probability above 0.15) that
   maximises it.
7. **Empty-list gate.** If the platform's mean log growth (Theil–Sen slope
   of log total daily visits) is below 0.01, the week is dead and the
   answer is the empty list — the only answer that scores on a week where
   nothing breaks out.

## Results on the public examples

All 13 pass: ex1 scores 1.0 (only `g114`), and the 12 practice snapshots
score 0.49–1.0 at the 0.4 bar, including 1.0 on all three no-breakout weeks.

| case | score | case | score | case | score |
| ---- | ----- | ---- | ----- | ---- | ----- |
| ex1  | 1.000 | p05  | 0.494 | p09  | 0.624 |
| p01  | 0.613 | p06  | 0.519 | p10  | 1.000 |
| p02  | 0.613 | p07  | 0.653 | p11  | 1.000 |
| p03  | 0.765 | p08  | 0.791 | p12  | 1.000 |
| p04  | 0.684 |      |       |      |       |

## Run it locally

```sh
# Rank one snapshot (input dir holds <id>.in, output dir gets <id>.out):
MAKEFUN_INPUT_DIR=./in MAKEFUN_OUTPUT_DIR=./out node main.ts
```

`main.ts` reads every `*.in` file in the input directory and writes
`{"ranked": [...]}` for each to the output directory. It defaults to
`/input` and `/output`, as the grader mounts them. Each case runs in about
0.2 s, well inside the 2 s cap.
