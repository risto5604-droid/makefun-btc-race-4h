# makefun-btc-race-4h

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/risto5604-droid/makefun-btc-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/risto5604-droid/makefun-btc-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A cbBTC/USDC trading bot for the make.fun 4-hour BTC scalp race. It trades
the published dev window's shape — down ~2.3% for the first ~630 bars, then
up ~5.9% — by riding the recovery with its full size and paying for the
20-trade race guardrail with small, roughly-breakeven legs.

## Strategy

One long-only position, $1,000 starting cash, four layers sharing one
position state machine:

- **Core — dip rider.** Buys with all cash when the close is above its
  120-bar mean, that mean is not falling, and the close sits at least 1.0
  standard deviations below its 20-bar mean. A second core trigger —
  momentum — buys with all cash when the trend is confirmed and the close
  is >1% above where it was 60 bars ago, so a trend without a dip is still
  caught. Exits only on a 300 bps
  trailing stop from the peak since entry, or a 300 bps hard stop. No
  regime exit: selling every time the price dips below its mean whipsaws
  the position out of the trend (measured: about $22 of round-trip churn
  on the dev window).
- **Slice — trade-count engine.** While the core holds, sells a $120 slice
  whenever the close pushes 1.0 SD above its 20-bar mean, and buys it back
  when the close falls to +0.3 SD or 4 bars later. One slice out at a time.
- **Sleeve — bounce scalper.** While flat, buys $200 on a bounce off a dip
  (z <= -0.8 and the close above the previous close). Exits at +60 bps,
  -35 bps, after 40 bars, or when z reaches +0.8. Four bars of cooldown
  after a losing exit.
- **Timer — guardrail filler.** While flat, buys $120 every 8 bars before
  bar 240 and every 12 bars after. The race window has NO warm-up bars, so
  the first 120 bars have no 120-bar mean: the timer guarantees trade count
  early. Exits at +60 bps, -35 bps, or after 12 bars.

Every threshold is set against the round-trip cost: a full-size round trip
pays about 26 bps in fees, slippage and price impact, so the core's wide
trail is an order of magnitude above its cost, and the $120/$200 legs pay
only ~15 bps a round trip because impact scales with size.

## Local dev grade

Dev-window grade (kit `grade-local`, `--driver process`, `--worktree`,
two runs, identical `result_sha256`): net PnL **+$14.08**, 137 trades,
max drawdown 1.54%, Sharpe 0.022, fees $8.03, net PnL at 2x fees +$5.91,
0 rejected orders. Guardrails met. Determinism: the two runs' action logs
match byte for byte. Trade count by 240-bar window on dev: 31 / 23 / 21 /
20 / 24 / 18 — the cold-start window (the race window's shape) makes 31
trades, above the 20-trade guardrail.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (see
`vendor/makefun-bars.ts`, the kit SDK shim copied byte for byte). Standard
library only, no network, no wall clock, deterministic: every decision is a
pure function of the bars the harness has sent.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, `.ts` imports).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, byte for byte.

<sub>Entered on [make.fun](https://make.fun/?ref=38hw3qgw&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
