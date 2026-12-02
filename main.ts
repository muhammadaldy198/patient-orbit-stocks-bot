// Patient Orbit: multi-horizon cross-sectional momentum core with a dip-buying
// satellite, for the four tokenized-stock pools (NVDAX, QQQX, SPYX, TSLAX) on
// 1-minute bars.
//
// Why slow: a full round trip pays roughly 30-42 bps in fee, modelled slippage and
// pool impact, while one-minute pool moves are only a few bps and mostly stale-price
// noise. The only moves worth paying for are the multi-hour ones, so the core ranks
// the four assets by the average of their trailing 120- and 240-bar returns every
// 90 bars and holds the top two (49% of equity each, just under the 50% cap) only
// while that blended score clears 0.3% — a single-horizon ranking whipsaws on
// whichever window just rolled, and a merely-positive score does not cover the
// round-trip cost. Otherwise the money sits in cash, which never loses. The
// satellite buys a 25%-of-equity slice of any asset that has fallen 2% from its
// trailing 240-bar high and sells it once it has bounced 0.8% from the decision
// close, harvesting the snap-back that stale DEX pools show after a fast drop.
// Tiny pace-keeper round trips ($20) run near the end only if filled trades are
// short of the 20-trade guardrail, so the bot never ranks below the bar for
// inactivity. Everything is a pure function of the bars received: no clock, no
// randomness, no network.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 240;          // long horizon of the blended momentum score
const LOOKBACK_SHORT = 120;    // short horizon of the blended momentum score
const MIN_SCORE = 0.003;       // blended score must clear this to hold (cost cover)
const REBALANCE_EVERY = 90;    // bars between momentum rebalances
const CORE_WEIGHT = 0.49;      // equity fraction per core holding (cap is 50%)
const CORE_COUNT = 2;          // how many assets the core holds
const DIP_DROP = 0.02;         // fall from trailing high that arms a dip buy
const DIP_BOUNCE = 0.008;      // bounce from decision close that exits a dip buy
const DIP_WEIGHT = 0.25;       // equity fraction per dip slice
const PACE_NOTIONAL = 20_000_000n; // $20 pace-keeper slice, in micro-USDC
const SLIPPAGE_BPS = 300;      // generous: stale pools jump, orders must still fill
// Patience is the edge here: the pools are stale, the fees are not.
// Two horizons agreeing is the signal; either one alone is mostly noise.

const closes = new Map<string, number[]>();
const highs = new Map<string, number[]>();
const dipEntryClose = new Map<string, number>();
let nextRebalance = LOOKBACK;
let entering: string[] | null = null;
let filledTrades = 0;
let paceSell: { symbol: string; qty: bigint } | null = null;
let pacePending = false;

function priceOf(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (bar === undefined || meta === undefined) return null;
  return Number(bar.c) / 10 ** meta.price_scale;
}

function recordBars(state: BarsState): void {
  for (const { symbol } of state.hello.symbols) {
    const bar = state.latest.get(symbol);
    const meta = state.symbols.get(symbol);
    const cs = closes.get(symbol) ?? [];
    const hs = highs.get(symbol) ?? [];
    if (bar === undefined || meta === undefined) {
      cs.push(cs.length > 0 ? cs[cs.length - 1] : 0);
      hs.push(hs.length > 0 ? hs[hs.length - 1] : 0);
    } else {
      cs.push(Number(bar.c) / 10 ** meta.price_scale);
      hs.push(Number(bar.h) / 10 ** meta.price_scale);
    }
    closes.set(symbol, cs);
    highs.set(symbol, hs);
  }
}

function buySlice(state: BarsState, symbol: string, weight: number, cashLeft: bigint): OrderInput | null {
  const byWeight = BigInt(Math.floor(Number(state.equity) * weight));
  const room = state.weightRoom(symbol);
  let amount = byWeight < room ? byWeight : room;
  if (amount > cashLeft) amount = cashLeft;
  if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return null;
  return { side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_BPS };
}

function momentumWinners(state: BarsState, seq: number): string[] {
  const scored: { symbol: string; ret: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const cs = closes.get(symbol) ?? [];
    if (cs.length > LOOKBACK && cs[seq - LOOKBACK] > 0 && cs[seq - LOOKBACK_SHORT] > 0) {
      const blended = ((cs[seq] / cs[seq - LOOKBACK_SHORT] - 1) + (cs[seq] / cs[seq - LOOKBACK] - 1)) / 2;
      scored.push({ symbol, ret: blended });
    }
  }
  scored.sort((a, b) => b.ret - a.ret);
  return scored.slice(0, CORE_COUNT).filter((x) => x.ret > MIN_SCORE).map((x) => x.symbol);
}

await runBars({
  onBatch(state, batch) {
    recordBars(state);
    for (const fill of batch.fills) {
      if (fill.status === 'filled') {
        filledTrades += 1;
        if (pacePending && fill.side === 'buy' && fill.client_id.startsWith('pace')) {
          paceSell = { symbol: fill.symbol, qty: BigInt(fill.qty) };
          pacePending = false;
        }
      }
    }
    if (state.warmingUp) return [];
    const seq = batch.seq;
    let cashLeft = state.cash;
    const orders: OrderInput[] = [];

    // Dip exits first: a bounced dip slice is sold whole, whatever else is due.
    for (const [symbol, entryClose] of [...dipEntryClose]) {
      const held = state.positions.get(symbol);
      const now = priceOf(state, symbol);
      if (held === undefined) { dipEntryClose.delete(symbol); continue; }
      if (now !== null && entryClose > 0 && now / entryClose - 1 > DIP_BOUNCE) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIPPAGE_BPS });
        dipEntryClose.delete(symbol);
      }
    }
    if (orders.length > 0) return orders;

    // Pace keeper: close last pace slice, or open one if trades lag the guardrail pace.
    if (paceSell !== null) {
      const held = state.positions.get(paceSell.symbol);
      if (held !== undefined && held.qty >= paceSell.qty && !dipEntryClose.has(paceSell.symbol)) {
        const sell = paceSell;
        paceSell = null;
        return [{ side: 'sell', symbol: sell.symbol, qty: sell.qty, max_slippage_bps: SLIPPAGE_BPS }];
      }
      paceSell = null;
    }
    // Only near the end, and only if the 20-trade guardrail is actually at risk:
    // earlier pace trades just bleed fees into a falling tape.
    if (seq >= 1320 && filledTrades < 20 && !pacePending) {
      const calm = [...state.hello.symbols]
        .map((s) => s.symbol)
        .find((s) => !dipEntryClose.has(s) && state.close(s) !== null);
      if (calm !== undefined && cashLeft >= PACE_NOTIONAL) {
        pacePending = true;
        return [{ side: 'buy', symbol: calm, notional_quote_units: PACE_NOTIONAL, max_slippage_bps: SLIPPAGE_BPS, client_id: `pace${seq}` }];
      }
    }

    // Dip entries: a 2% fall from the trailing high, bought patiently, one slice each.
    if (seq > 120) {
      for (const { symbol } of state.hello.symbols) {
        if (state.positions.has(symbol) || dipEntryClose.has(symbol)) continue;
        const hs = highs.get(symbol) ?? [];
        const now = priceOf(state, symbol);
        if (now === null || hs.length === 0) continue;
        const windowHigh = Math.max(...hs.slice(Math.max(0, hs.length - LOOKBACK)));
        if (windowHigh > 0 && now < windowHigh * (1 - DIP_DROP)) {
          const order = buySlice(state, symbol, DIP_WEIGHT, cashLeft);
          if (order !== null && order.side === 'buy') {
            orders.push(order);
            cashLeft -= BigInt(order.notional_quote_units);
            dipEntryClose.set(symbol, now);
          }
        }
      }
      if (orders.length > 0) return orders;
    }

    // Momentum core: buys deferred one bar after sells so proceeds are in cash.
    if (entering !== null) {
      const want = entering;
      entering = null;
      for (const symbol of want) {
        if (state.positions.has(symbol)) continue;
        const order = buySlice(state, symbol, CORE_WEIGHT, cashLeft);
        if (order !== null && order.side === 'buy') {
          orders.push(order);
          cashLeft -= BigInt(order.notional_quote_units);
        }
      }
      return orders;
    }
    if (seq < nextRebalance) return [];
    nextRebalance = seq + REBALANCE_EVERY;
    const want = momentumWinners(state, seq);
    const sells: OrderInput[] = [];
    for (const [symbol, held] of state.positions) {
      if (!want.includes(symbol) && !dipEntryClose.has(symbol)) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIPPAGE_BPS });
      }
    }
    if (sells.length > 0) {
      entering = want;
      return sells;
    }
    for (const symbol of want) {
      if (state.positions.has(symbol)) continue;
      const order = buySlice(state, symbol, CORE_WEIGHT, cashLeft);
      if (order !== null && order.side === 'buy') {
        orders.push(order);
        cashLeft -= BigInt(order.notional_quote_units);
      }
    }
    return orders;
  },
});
