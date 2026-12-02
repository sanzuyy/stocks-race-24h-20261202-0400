// StockLatch — a paper-trading bot for the make.fun 24-hour tokenized-stocks race.
//
// It trades NVDAx and TSLAx (the two xStocks that actually move minute to minute;
// QQQx and SPYx barely twitch on 1-minute bars, so chasing them only pays fees)
// with $1,000 of paper money, long only, on 1-minute on-chain bars.
//
// Two sleeves, kept apart in the bot's own books and reconciled from the fills
// every batch reports:
//
//   - Core: a slow breakout rider. It buys when the close prints a new high over
//     the last 240 bars (four hours), up to half the equity, and it rides the
//     move until the close falls back under the 240-bar low or gives back 110
//     bps from the peak it reached while held. One position per symbol, and it
//     only ever re-enters on a fresh 240-bar high, so on a flat or falling day
//     it simply stays in cash instead of bleeding fees.
//   - Scalp: a small dip buyer that keeps the trade count up. It buys one $25
//     slice when the close sits at least 10 bps under the mean of the last 30
//     closes, and sells that slice as soon as it is worth 30 bps over what it
//     cost. The slices are tiny on purpose: the race needs 20 trades, and a
//     $25 round trip costs only a few cents, so the sleeve buys the guardrail
//     without eating the core's profit.
//
// Everything is bigint arithmetic and the only inputs are the bars the harness
// sends, so two runs on the same window answer byte for byte the same. No
// clock, no randomness, no network, no files outside this repository.

import { BPS, runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

/** The two symbols the bot trades. */
const TRADED = ['NVDAX', 'TSLAX'] as const;
/** Bars of history a breakout needs: four hours of one-minute bars. */
const BREAKOUT_BARS = 240;
/** The core sleeve's biggest single buy, in micro-USDC. */
const CORE_SLICE = 500_000_000n;
/** How far the close may fall from its peak while the core holds, in bps. */
const TRAIL_BPS = 110n;
/** Bars of history the scalp sleeve's mean uses. */
const SCALP_MEAN_BARS = 30;
/** How far under its mean a close must sit before the scalp buys, in bps. */
const SCALP_DIP_BPS = 10n;
/** The gain, over cost, at which the scalp sells its slice, in bps. */
const SCALP_TAKE_BPS = 30n;
/** The scalp sleeve's slice, in micro-USDC. */
const SCALP_SLICE = 25_000_000n;
/** Slippage left wide open; the fills are what they are at these sizes. */
const MAX_SLIPPAGE_BPS = 10_000;

type Sleeve = { qty: bigint; cost: bigint };

/** One sleeve's books per symbol. */
const books = new Map<string, { core: Sleeve; scalp: Sleeve; peak: bigint }>();
for (const s of TRADED) books.set(s, { core: { qty: 0n, cost: 0n }, scalp: { qty: 0n, cost: 0n }, peak: 0n });

/** Every close seen so far, per symbol, in batch order. */
const closes = new Map<string, bigint[]>();
for (const s of TRADED) closes.set(s, []);

/** The biggest of a list of bigints. */
function maxOf(xs: readonly bigint[]): bigint {
  let m = xs[0]!;
  for (const x of xs) if (x > m) m = x;
  return m;
}

/** The smallest of a list of bigints. */
function minOf(xs: readonly bigint[]): bigint {
  let m = xs[0]!;
  for (const x of xs) if (x < m) m = x;
  return m;
}

/** The mean of a list of bigints, truncated. */
function meanOf(xs: readonly bigint[]): bigint {
  let sum = 0n;
  for (const x of xs) sum += x;
  return sum / BigInt(xs.length);
}

/**
 * The smallest of several bigints. A buy is capped three ways at once — by
 * the sleeve's slice, by the weight room left under the 50% cap, and by the
 * cash on hand — and the binding one is whichever of the three is smallest.
 */
function minBig(...xs: bigint[]): bigint {
  let m = xs[0]!;
  for (const x of xs) if (x < m) m = x;
  return m;
}

/** How much of `symbol` the bot may still buy before the 50% weight cap. */
function weightRoom(state: BarsState, symbol: string): bigint {
  const heldQty = state.positions.get(symbol)?.qty ?? 0n;
  const heldValue = state.value(symbol, heldQty);
  const room = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS - heldValue;
  return room > 0n ? room : 0n;
}

/** Fold one filled order into the sleeve its client id names. */
function applyFill(state: BarsState, fill: Batch['fills'][number]): void {
  if (fill.status !== 'filled') return;
  const id = fill.client_id;
  const sleeve = id.startsWith('C-') ? 'core' : id.startsWith('S-') ? 'scalp' : null;
  if (sleeve === null) return;
  const book = books.get(fill.symbol);
  if (book === undefined) return;
  const slot = book[sleeve];
  const qty = BigInt(fill.qty);
  const notional = BigInt(fill.notional_quote_units);
  if (fill.side === 'buy') {
    slot.qty += qty;
    slot.cost += notional;
    if (sleeve === 'core') {
      const close = state.close(fill.symbol);
      if (close !== null) book.peak = close;
    }
  } else if (slot.qty > 0n) {
    slot.cost = (slot.cost * (slot.qty - qty)) / slot.qty;
    slot.qty -= qty;
    if (sleeve === 'core' && slot.qty === 0n) book.peak = 0n;
  }
}

await runBars({
  onBatch(state, batch) {
    // Remember this batch's closes, then reconcile the sleeves from the fills
    // the batch reports (orders decided one batch ago, filled at this open).
    for (const symbol of TRADED) {
      const close = state.close(symbol);
      if (close !== null) closes.get(symbol)!.push(close);
    }
    for (const fill of batch.fills) applyFill(state, fill);

    const orders: OrderInput[] = [];
    const seq = state.seq;

    for (const symbol of TRADED) {
      const hist = closes.get(symbol)!;
      const close = hist[hist.length - 1];
      if (close === undefined) continue;
      const book = books.get(symbol)!;

      // --- core sleeve: 240-bar breakout, trailing stop, breakdown exit ---
      if (hist.length > BREAKOUT_BARS) {
        const window = hist.slice(hist.length - BREAKOUT_BARS - 1, hist.length - 1);
        if (book.core.qty > 0n) {
          if (close > book.peak) book.peak = close;
          const fellBack = book.peak > 0n && ((book.peak - close) * BPS) / book.peak >= TRAIL_BPS;
          if (close < minOf(window) || fellBack) {
            orders.push({ side: 'sell', symbol, qty: book.core.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `C-sell-${symbol}-${seq}` });
          }
        } else if (close > maxOf(window)) {
          const size = minBig(CORE_SLICE, weightRoom(state, symbol), state.cash);
          if (size >= BigInt(state.hello.fees.min_notional_quote_units)) {
            orders.push({ side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `C-buy-${symbol}-${seq}` });
          }
        }
      }

      // --- scalp sleeve: buy the dip, sell the small gain ---
      if (hist.length > SCALP_MEAN_BARS) {
        const mean = meanOf(hist.slice(hist.length - SCALP_MEAN_BARS - 1, hist.length - 1));
        if (book.scalp.qty > 0n) {
          const worth = state.value(symbol, book.scalp.qty, close);
          const gainBps = book.scalp.cost > 0n ? ((worth - book.scalp.cost) * BPS) / book.scalp.cost : 0n;
          if (gainBps >= SCALP_TAKE_BPS) {
            orders.push({ side: 'sell', symbol, qty: book.scalp.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `S-sell-${symbol}-${seq}` });
          }
        } else if (close * BPS <= mean * (BPS - SCALP_DIP_BPS)) {
          const size = minBig(SCALP_SLICE, weightRoom(state, symbol), state.cash);
          if (size >= BigInt(state.hello.fees.min_notional_quote_units)) {
            orders.push({ side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `S-buy-${symbol}-${seq}` });
          }
        }
      }
    }

    return orders;
  },
});
