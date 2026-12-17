// Hourly Ladder — cross-sectional momentum with dip adds on Solana hourly bars.
//
// Buy-and-hold spreads $10,000 evenly over all seven symbols and takes whatever the
// 72 hours give. This bot tries to beat it by owning less, better: it ranks the
// universe every bar by a volatility-adjusted blend of 6h and 18h momentum, holds
// only the top three at near the 25% weight cap, and rebalances every 36 bars.
// A held coin that dips 6% while its 18h trend is still up gets one ladder add
// toward the cap instead of a panic sell; a coin whose momentum breaks, or that
// falls 12% from its peak value, is sold outright. When nothing in the universe
// has positive momentum, it holds the single strongest name at half weight and
// keeps the rest in cash rather than catching a falling market with both hands.
//
// Anti-zero-trade is structural: it enters on the first tradable bars (short
// lookbacks until 18h of history exists, so a window with no warm-up still trades
// from hour three), rebalances on a fixed cadence, and counts its own fills — if
// it is behind the 8-trade guardrail pace late in the window, it rotates a small
// slice into the strongest name it does not hold. It can be wrong, but it cannot
// sit at zero trades.
//
// Deterministic: no clock, no randomness, ties broken by symbol name.

import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

export interface Params {
  topN: number;
  weightBps: number; // target weight per held name, under the 2500 cap
  rebalanceEvery: number; // bars
  fastHours: number;
  slowHours: number;
  dipAddPct: number; // add when value falls this far below cost, trend intact
  stopPct: number; // sell when value falls this far below cost
  trailPct: number; // sell when value falls this far from peak
  minTrades: number; // guardrail
  slipBps: number;
}

export const DEFAULTS: Params = {
  topN: 3,
  weightBps: 2450,
  rebalanceEvery: 36,
  fastHours: 6,
  slowHours: 18,
  dipAddPct: 0.06,
  stopPct: 0.1,
  trailPct: 0.12,
  minTrades: 8,
  slipBps: 300,
};

interface Held {
  peakValue: number; // quote units, best mark seen
  dipAdded: boolean;
  entrySeq: number;
}

export function createStrategy(p: Params = DEFAULTS) {
  const closes = new Map<string, number[]>();
  const held = new Map<string, Held>();
  let fills = 0;
  let lastRebalance = -100;
  let started = false;

  function ret(symbol: string, hours: number): number | null {
    const c = closes.get(symbol);
    if (c === undefined || c.length <= hours) return null;
    const then = c[c.length - 1 - hours]!;
    if (then <= 0) return null;
    return c[c.length - 1]! / then - 1;
  }

  function vol(symbol: string, hours: number): number {
    const c = closes.get(symbol);
    if (c === undefined || c.length < 3) return 0.01;
    const n = Math.min(hours, c.length - 1);
    let mean = 0;
    const rs: number[] = [];
    for (let i = c.length - n; i < c.length; i++) {
      const r = c[i]! / c[i - 1]! - 1;
      rs.push(r);
      mean += r;
    }
    mean /= rs.length;
    let varSum = 0;
    for (const r of rs) varSum += (r - mean) * (r - mean);
    return Math.max(0.002, Math.sqrt(varSum / rs.length));
  }

  /** Momentum score: blend of fast/slow returns, scaled by hourly volatility. */
  function score(symbol: string): number | null {
    const slow = ret(symbol, p.slowHours) ?? ret(symbol, Math.max(3, Math.floor(p.slowHours / 2)));
    const fast = ret(symbol, p.fastHours) ?? ret(symbol, 3);
    if (fast === null && slow === null) return null;
    const blended = 0.45 * (fast ?? 0) + 0.55 * (slow ?? fast ?? 0);
    return blended / (vol(symbol, p.slowHours) * Math.sqrt(p.slowHours));
  }

  return {
    onBatch(state: BarsState, batch: Batch): OrderInput[] {
      for (const s of state.hello.symbols) {
        const c = state.close(s.symbol);
        const arr = closes.get(s.symbol) ?? [];
        if (c !== null) arr.push(Number(c));
        closes.set(s.symbol, arr);
      }
      for (const f of batch.fills) if (f.status === 'filled') fills += 1;
      if (state.warmingUp) return [];

      const seq = batch.seq - state.warmupBars;
      const equity = Number(state.equity);
      const cash = Number(state.cash);
      const minNotional = Number(state.hello.fees.min_notional_quote_units);
      const orders: OrderInput[] = [];
      const pendingSell = new Set<string>();

      // Bookkeeping for positions the account no longer shows.
      for (const symbol of [...held.keys()]) {
        if (!state.positions.has(symbol)) held.delete(symbol);
      }
      for (const symbol of state.positions.keys()) {
        if (!held.has(symbol)) held.set(symbol, { peakValue: 0, dipAdded: false, entrySeq: seq });
      }

      const ranked = state.hello.symbols
        .map((s) => s.symbol)
        .map((symbol) => ({ symbol, score: score(symbol), slow: ret(symbol, p.slowHours) ?? ret(symbol, 12) }))
        .filter((x) => x.score !== null)
        .sort((a, b) => b.score! - a.score! || (a.symbol < b.symbol ? -1 : 1));
      if (ranked.length === 0) return [];

      const anyPositive = ranked.some((x) => x.score! > 0);
      const target = anyPositive
        ? ranked.filter((x) => x.score! > 0).slice(0, p.topN).map((x) => x.symbol)
        : [ranked[0]!.symbol];
      const targetWeight = anyPositive ? p.weightBps : Math.floor(p.weightBps / 2);

      const sell = (symbol: string): boolean => {
        const pos = state.positions.get(symbol);
        if (pos === undefined || orders.length >= state.hello.caps.max_orders_per_bar) return false;
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: p.slipBps });
        pendingSell.add(symbol);
        return true;
      };
      const buyToWeight = (symbol: string, weightBps: number, cashLeft: number): number => {
        // Returns quote units spent (0 when nothing sent).
        if (orders.length >= state.hello.caps.max_orders_per_bar) return 0;
        const pos = state.positions.get(symbol);
        const current = pos === undefined ? 0 : Number(state.value(symbol, pos.qty));
        const want = (equity * weightBps) / 10_000 - current;
        const room = Number(state.weightRoom(symbol));
        const amount = Math.floor(Math.min(want, room, cashLeft));
        if (amount < minNotional) return 0;
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(amount),
          max_slippage_bps: p.slipBps,
        });
        return amount;
      };

      // 1) Risk exits every bar, rebalance or not.
      for (const [symbol, h] of held) {
        const pos = state.positions.get(symbol);
        if (pos === undefined) continue;
        const value = Number(state.value(symbol, pos.qty));
        const cost = Number(pos.cost);
        if (value > h.peakValue) h.peakValue = value;
        const info = ranked.find((x) => x.symbol === symbol);
        const broken = info === undefined || info.score! <= -0.5;
        if (value < cost * (1 - p.stopPct) || (h.peakValue > cost * 1.05 && value < h.peakValue * (1 - p.trailPct)) || broken) {
          sell(symbol);
        }
      }

      // 2) Dip ladder add: down but not broken, once per position.
      let cashLeft = cash;
      for (const [symbol, h] of held) {
        if (pendingSell.has(symbol) || h.dipAdded) continue;
        const pos = state.positions.get(symbol);
        if (pos === undefined) continue;
        const value = Number(state.value(symbol, pos.qty));
        const cost = Number(pos.cost);
        const info = ranked.find((x) => x.symbol === symbol);
        if (value <= cost * (1 - p.dipAddPct) && value > cost * (1 - p.stopPct) && info !== undefined && (info.slow ?? 0) > 0) {
          const spent = buyToWeight(symbol, p.weightBps, cashLeft);
          if (spent > 0) {
            h.dipAdded = true;
            cashLeft -= spent;
          }
        }
      }

      // 3) Rebalance on cadence (and immediately at the start): sell names that
      //    fell out of the target, buy target names up to weight with cash on hand.
      //    Sell proceeds land next bar, so buys after sells wait one bar naturally
      //    through the cash check.
      const due = !started || seq - lastRebalance >= p.rebalanceEvery;
      if (due) {
        started = true;
        lastRebalance = seq;
        for (const symbol of [...state.positions.keys()]) {
          if (!target.includes(symbol) && !pendingSell.has(symbol)) sell(symbol);
        }
        for (const symbol of target) {
          if (pendingSell.has(symbol)) continue;
          cashLeft -= buyToWeight(symbol, targetWeight, cashLeft);
        }
      }

      // 4) Guardrail pace: late in the window, if fills lag, rotate a small slice
      //    into the strongest name not held. Never let the run end under 8 trades.
      if (seq >= 40 && fills + orders.length < p.minTrades && orders.length === 0) {
        const fresh = ranked.find((x) => !state.positions.has(x.symbol));
        if (fresh !== undefined) buyToWeight(fresh.symbol, 600, cashLeft);
      }

      return orders;
    },
  };
}
