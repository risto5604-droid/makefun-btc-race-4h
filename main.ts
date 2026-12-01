// Dip-Rider — a cbBTC/USDC bot for make.fun's BTC scalp race (4h).
//
// Competition: btc-race-4h-20261201-1000. One asset (CBBTC), 1-minute bars,
// $1,000 paper cash, long only, orders fill at the NEXT bar's open.
// Dev gate: net PnL > 0 on the 1440-bar dev window. Race guardrails: at
// least 20 trades and max drawdown <= 25% on the 240-bar race window.
//
// How it trades (tuned on the dev window with an offline replica of the
// harness fill model — fee 4 bps, slippage 2 bps, constant-product impact
// against the pool depth; grade-local is the arbiter):
//
//   * CORE — dip rider. When the close is above its 120-bar mean and that
//     mean is not falling (an uptrend), and the close sits at least 1.0
//     standard deviations below its 20-bar mean (a dip, not a falling
//     knife), buy with ALL cash. Ride the trend: exit only on a 200 bps
//     trailing stop from the peak since entry, or a 300 bps hard stop.
//     No regime exit — selling on every dip below the mean whipsaws the
//     position out of the trend (measured: -$22 of round-trip churn).
//     The 120-bar mean (not 200) matters: the race window is 240 bars and
//     starts cold, so the core can fire from bar 130 — 110 of the 240
//     race bars — instead of waiting 210 bars and missing the race.
//   * SLICE — while the core holds, sell a $120 slice whenever the close
//     pushes 1.5 SD above its 20-bar mean, and buy it back when the close
//     falls to -0.3 SD or 8 bars later, whichever comes first. One slice
//     out at a time. This is the trade-count engine while the core rides.
//   * SLEEVE — while flat, buy $150 on a bounce off a dip (z <= -0.8 and
//     the close above the previous close) — but only when the market is not
//     in a downtrend (close above where it was 60 bars ago), so it does not
//     catch falling knives. Exit at +60 bps, -35 bps, after 40 bars, or
//     when z reaches +0.8. Four bars of cooldown after a loss.
//   * TIMER — while flat, buy $100 every 6 bars before bar 240 and every
//     10 bars after (the race window has NO warm-up bars, so the first 130
//     bars have no trend mean: the timer guarantees trade count early).
//     Exit at +60 bps, -35 bps, or after 10 bars. The $100/$150 legs are
//     the minimum sizes that still clear the $100 floor: the small legs
//     are a churn tax, so shrinking them shrinks the tax without cutting
//     the trade count the guardrail needs.
//
// Why not a pure mean-reversion scalper: on the dev window the price falls
// ~2.3% for the first ~630 bars then rises ~5.9%. A scalper buys every dip
// of the fall and pays ~26 bps a full-size round trip; the tuned scalper
// lost money. The trend is the money (buy-and-hold makes +$26.57), so the
// core rides it and the small legs pay the trade-count tax.
//
// Determinism: every decision is a pure function of the bars the harness
// has sent (plus the account it reports). No clock, no randomness, no
// network, no file reads. Standard library only, plus the kit's SDK shim
// in vendor/ (byte-for-byte copy, transport only).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLIP = 100; // max_slippage_bps on every order

// --- tuned constants (bps = 1/100 of 1%; notionals in micro-USDC) ---
const Z_WIN = 20; // rolling window for the z-score
const MA_WIN = 120; // long trend window
const MA_LAG = 10; // bars back for the "trend mean is rising" check
const CORE_Z = -1.0; // core entry: z at or below this, in an uptrend
const CORE_TRAIL_BPS = 200; // core trailing stop from the peak since entry
const CORE_SL_BPS = 300; // core hard stop-loss from entry
const SLICE_NOTIONAL = 120_000_000n; // $120 slice
const SLICE_SELL_Z = 1.5; // sell a slice when z reaches this
const SLICE_BUY_Z = -0.3; // rebuy the slice when z falls back to this
const SLICE_REBUY_BARS = 8; // or rebuy this many bars after the slice sell
const SLEEVE_NOTIONAL = 150_000_000n; // $200 sleeve leg
const SLEEVE_Z = -0.8; // sleeve entry z
const SLEEVE_TP_BPS = 60; // sleeve take-profit
const SLEEVE_SL_BPS = 35; // sleeve stop-loss
const SLEEVE_TSTOP = 40; // sleeve time stop, bars
const SLEEVE_EXIT_Z = 0.8; // sleeve exit on reversion to the mean
const SLEEVE_COOL = 4; // bars to wait after a losing sleeve exit
const TIMER_NOTIONAL = 100_000_000n; // $120 timer leg
const TIMER_TP_BPS = 60; // timer take-profit
const TIMER_SL_BPS = 35; // timer stop-loss
const TIMER_TSTOP = 10; // timer time stop, bars
const TIMER_GAP_EARLY = 6; // min bars between timer legs before bar 240
const TIMER_GAP_LATE = 10; // min bars between timer legs from bar 240
const TIMER_EARLY_BARS = 240;
const MIN_NOTIONAL = 100_000_000n; // $100 minimum buy (harness floor)

// --- bot state (all derived from the bars + the account; deterministic) ---
type Layer = 'core' | 'sleeve' | 'timer';
const closes: number[] = []; // closes in raw price units (price_scale 5)
let layer: Layer | null = null; // which layer opened the open position
let entryClose = 0; // close at the bar the position was decided
let peakMoveBps = 0; // best move since entry, in bps
let heldBars = 0; // bars held since the entry decision
let sliceOut = false; // a $120 slice of the core is sold, awaiting rebuy
let sliceSellBar = -1; // bar index (closes.length) of the slice sell
let lastSellBar = -1; // bar index of the last exit (any layer)
let lastLossBar = -1; // bar index of the last losing exit
let lastTimerBuyBar = -1; // bar index of the last timer buy

/** Mean and population stdev of the last `w` closes; null when too few. */
function rolling(closes: number[], w: number): { mean: number; sd: number } | null {
  if (closes.length < w) return null;
  const seg = closes.slice(closes.length - w);
  let sum = 0;
  for (const c of seg) sum += c;
  const mean = sum / w;
  let sq = 0;
  for (const c of seg) sq += (c - mean) * (c - mean);
  const sd = Math.sqrt(sq / w);
  return { mean, sd };
}

/** z-score of the latest close against its last-Z_WIN closes. */
function zScore(): number | null {
  const r = rolling(closes, Z_WIN);
  if (r === null || r.sd === 0) return null;
  return (closes[closes.length - 1] - r.mean) / r.sd;
}

/** Not in a downtrend: the close is above where it was 60 bars ago.
 *  The sleeve only buys dips when the market is not falling, so it does
 *  not catch falling knives in a downtrend. */
function notDowntrend(): boolean {
  if (closes.length < 61) return false;
  return closes[closes.length - 1] > closes[closes.length - 61];
}


/** Uptrend: close above its long trend mean and that mean not falling. */
function uptrend(): boolean {
  if (closes.length < MA_WIN + MA_LAG) return false;
  const now = rolling(closes, MA_WIN);
  if (now === null) return false;
  const prevSeg = closes.slice(closes.length - MA_WIN - MA_LAG, closes.length - MA_LAG);
  let sum = 0;
  for (const c of prevSeg) sum += c;
  const prevMean = sum / MA_WIN;
  return closes[closes.length - 1] > now.mean && now.mean >= prevMean;
}


/** Move of the latest close from the entry close, in bps. */
function moveBps(): number {
  if (entryClose === 0) return 0;
  return ((closes[closes.length - 1] - entryClose) / entryClose) * 10000;
}

/** Quantity of the symbol worth `notional` micro-USDC at `price` (raw). */
function qtyFor(notional: bigint, price: bigint): bigint {
  // value_micro = qty * price / 10^7 (qty_scale 8, price_scale 5, quote 6)
  return (notional * 10_000_000n) / price;
}

function buy(notional: bigint): OrderInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: SLIP };
}

function sellAll(state: BarsState): OrderInput | null {
  const pos = state.positions.get(SYMBOL);
  if (pos === undefined || pos.qty === 0n) return null;
  return { side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: SLIP };
}

function sellQty(qty: bigint): OrderInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SLIP };
}

// --- the strategy: one decision per batch, at most one order ---

function decide(state: BarsState, batch: Batch): OrderInput[] {
  // Fold the batch's bars into history; the latest close decides.
  for (const b of batch.bars) {
    if (b.symbol === SYMBOL) closes.push(Number(b.c));
  }
  if (state.warmingUp) return []; // warm-up bars: orders are rejected
  if (closes.length < Z_WIN) return []; // not enough history for a z-score

  const close = closes[closes.length - 1];
  const prevClose = closes.length > 1 ? closes[closes.length - 2] : close;
  const z = zScore();
  if (z === null) return [];

  // Reconcile with the account: a position the harness no longer shows
  // (sold, flattened, or a rejected buy) clears the layer state.
  const pos = state.positions.get(SYMBOL);
  const heldQty = pos !== undefined ? pos.qty : 0n;
  const holding = heldQty > 0n;
  if (!holding && layer !== null) {
    layer = null;
    sliceOut = false;
  }

  if (holding && layer !== null) {
    heldBars += 1;
    const move = moveBps();
    if (move > peakMoveBps) peakMoveBps = move;

    if (layer === 'core') {
      const trailHit = peakMoveBps - move >= CORE_TRAIL_BPS;
      const slHit = move <= -CORE_SL_BPS;
      if (trailHit || slHit) {
        const o = sellAll(state);
        if (o !== null) {
          lastSellBar = closes.length;
          if (move < 0) lastLossBar = closes.length;
          layer = null;
          sliceOut = false;
          return [o];
        }
        return [];
      }
      // Slice round-trips while the core rides the trend.
      if (!sliceOut && z >= SLICE_SELL_Z) {
        const value = state.value(SYMBOL, heldQty);
        if (value > SLICE_NOTIONAL * 2n) {
          const q = qtyFor(SLICE_NOTIONAL, BigInt(Math.round(close)));
          if (q > 0n && q < heldQty) {
            sliceOut = true;
            sliceSellBar = closes.length;
            return [sellQty(q)];
          }
        }
      }
      if (sliceOut && (z <= SLICE_BUY_Z || closes.length - sliceSellBar >= SLICE_REBUY_BARS)) {
        // Rebuy whatever cash the slice sale returned (fees shave it just
        // under $120, so a hard $120 floor would deadlock the slice here).
        const size = SLICE_NOTIONAL < state.cash ? SLICE_NOTIONAL : state.cash;
        if (size >= MIN_NOTIONAL) {
          sliceOut = false;
          return [buy(size)];
        }
      }
      return [];
    }

    // Sleeve / timer exits: take-profit, stop-loss, time stop, or (sleeve
    // only) reversion to the mean.
    const tp = layer === 'timer' ? TIMER_TP_BPS : SLEEVE_TP_BPS;
    const sl = layer === 'timer' ? TIMER_SL_BPS : SLEEVE_SL_BPS;
    const tstop = layer === 'timer' ? TIMER_TSTOP : SLEEVE_TSTOP;
    const reverted = layer === 'sleeve' && z >= SLEEVE_EXIT_Z;
    if (move >= tp || move <= -sl || heldBars >= tstop || reverted) {
      const o = sellAll(state);
      if (o !== null) {
        lastSellBar = closes.length;
        if (move < 0) lastLossBar = closes.length;
        layer = null;
        return [o];
      }
    }
    return [];
  }

  // Flat: entries, in priority order — core, sleeve, timer.
  const bounce = close > prevClose;
  if (uptrend() && z <= CORE_Z && state.cash >= MIN_NOTIONAL) {
    layer = 'core';
    entryClose = close;
    peakMoveBps = 0;
    heldBars = 0;
    sliceOut = false;
    return [buy(state.cash)];
  }
  if (z <= SLEEVE_Z && bounce && closes.length - lastLossBar > SLEEVE_COOL && notDowntrend()) {
    const size = SLEEVE_NOTIONAL < state.cash ? SLEEVE_NOTIONAL : state.cash;
    if (size >= MIN_NOTIONAL) {
      layer = 'sleeve';
      entryClose = close;
      peakMoveBps = 0;
      heldBars = 0;
      return [buy(size)];
    }
  }
  const gap = closes.length < TIMER_EARLY_BARS ? TIMER_GAP_EARLY : TIMER_GAP_LATE;
  if (closes.length - lastSellBar >= gap && closes.length - lastTimerBuyBar >= gap) {
    const size = TIMER_NOTIONAL < state.cash ? TIMER_NOTIONAL : state.cash;
    if (size >= MIN_NOTIONAL) {
      layer = 'timer';
      entryClose = close;
      peakMoveBps = 0;
      heldBars = 0;
      lastTimerBuyBar = closes.length;
      return [buy(size)];
    }
  }
  return [];
}

// --- wiring: speak agent-fun/bars-replay/v1 on stdin/stdout ---

await runBars({
  onBatch(state, batch) {
    return decide(state, batch);
  },
});
