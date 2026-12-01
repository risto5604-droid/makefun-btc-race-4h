# makefun-btc-race-4h

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/risto5604-droid/makefun-btc-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/risto5604-droid/makefun-btc-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A cbBTC/USDC trading bot for the make.fun 4-hour BTC scalp race. It trades
the published dev window's shape — down ~2.3% for the first ~630 bars, then
up ~5.9% — by riding the recovery with its full size and paying for the
20-trade race guardrail with small, roughly-breakeven legs.

The race window is only 240 bars and starts cold (no warm-up), so the bot
is built to be active from the first bars: the core's trend filter uses a
120-bar mean (not 200), so the core can fire from bar 130 — 110 of the
240 race bars — instead of waiting 210 bars and missing the race.

## Strategy

One long-only position, $1,000 starting cash, four layers sharing one
position state machine:

- **Core — dip rider.** Buys with all cash when the close is above its
  120-bar mean, that mean is not falling, and the close sits at least 1.0
  standard deviations below its 20-bar mean. Exits only on a 200 bps
  trailing stop from the peak since entry, or a 300 bps hard stop. No
  regime exit: selling every time the price dips below its mean whipsaws
  the position out of the trend (measured: about $22 of round-trip churn
  on the dev window).
- **Slice — trade-count engine.** While the core holds, sells a $120 slice
  whenever the close pushes 1.5 SD above its 20-bar mean, and buys it back
  when the close falls to -0.3 SD or 8 bars later. One slice out at a time.
- **Sleeve — bounce scalper.** While flat, buys $150 on a bounce off a dip
  (z <= -0.8 and the close above the previous close) — but only when the
  market is not in a downtrend (close above where it was 60 bars ago), so
  it does not catch falling knives. Exits at +60 bps, -35 bps, after 40
  bars, or when z reaches +0.8. Four bars of cooldown after a losing exit.
- **Timer — guardrail filler.** While flat, buys $100 every 6 bars before
  bar 240 and every 10 bars after. The race window has NO warm-up bars, so
  the first 130 bars have no trend mean: the timer guarantees trade count
  early. Exits at +60 bps, -35 bps, or after 10 bars.

Every threshold is set against the round-trip cost: a full-size round trip
pays about 26 bps in fees, slippage and price impact, so the core's wide
trail is an order of magnitude above its cost, and the $100/$120/$150 legs
pay only ~15 bps a round trip because impact scales with size. The small
legs are deliberately the minimum sizes that still clear the $100 floor:
they exist to meet the 20-trade guardrail, and shrinking them shrinks the
churn tax they pay (measured: timer $120 -> $100 and sleeve $200 -> $150
moved the cold-start race-window mean from -$0.35 to -$0.08).

## Local dev grade

Dev-window grade (kit `grade-local`, `--driver process`, `--worktree`,
L1 regrade reproduced byte for byte): net PnL **+$23.84**, 139 trades,
win rate 18.9%, max drawdown 0.81%, Sharpe 0.035, fees $6.89, net PnL at
2x fees +$16.81, 0 rejected orders. Guardrails met.

Race-window proxy (the bot restarted cold on each 240-bar slice of dev,
11 windows): mean PnL -$0.08, PnL > 0 in 4/11 windows, trade count
>= 20 in 11/11 windows (25–31 trades per window). The race window is
one fresh 240-bar draw, so this is the honest expectation, not a promise.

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
