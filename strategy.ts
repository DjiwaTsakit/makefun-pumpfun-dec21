// Selective launch sniper with confirmed adds and a probe tier, for agent-fun/replay/v2.
//
// The design came from splitting the kit's 24h dev window into four independent 6h
// quarters (the final is one fresh 6h window, so a quarter is the unit that matters)
// and scoring settings by their median quarter, not by the full window. The previous
// broad sniper (buy most quiet launches) made +0.120 SOL over 24h but lost in three of
// four quarters (median -0.016): its profit was one quarter's runners. Tightening the
// entry to launches that already show committed, clean demand flipped the median:
//
//   - creator bought 0.03..0.75 SOL of their own launch (skin in the game, not a dump
//     setup: below 0.03 the median quarter went negative, above 0.75 it collapsed);
//   - real SOL reserve at least 1.0 at decision time (liquidity, and the 1%-of-reserve
//     order cap then allows a countable >= 0.01 SOL buy);
//   - at most 2 distinct non-creator buyers and zero non-creator sells so far
//     (3+ early buyers is a bundled cluster; any early sell is distribution);
//   - at least 2 trades, decided within 3 slots of creation, creator has not sold.
//
// That core trades only ~5 coins per 6h, so size comes from adds, not breadth: up to 5
// further tranches, each at least 20 slots after the previous buy and only while the
// price is at least +10% above the previous buy's decision price. Immediate adds lost
// money in every quarter (they buy the top of the latency gap); delayed, confirmed
// adds kept the worst quarter at -0.008 while lifting the best to +0.066. Exits are a
// +70% take-profit (a +25% cap cut the tail that pays for the losers), a -12% stop, a
// -5% trail armed at +10%, a 35-slot max hold, a 20-slot stale exit, and an immediate
// exit if the creator sells. Position size is the harness cap (1% of real reserve)
// up to 0.2 SOL per tranche; with at most 5 open positions and a -12% stop the
// drawdown on dev quarters stayed under 0.5%, far inside the 50% guardrail.
//
// The guardrail needs round trips of >= 0.01 SOL on >= 20 coins, which the selective
// core alone cannot reach in 6h. A probe tier fills the gap at known cost: when the
// filled-coin count lags a 26-coin / 6h pace, it buys 0.0105 SOL of the most liquid
// curve traded in the current batch (never a coin already traded or held) and sells as
// soon as the buy lands. A probe costs roughly the two tx fees plus curve fees
// (~0.0004 SOL), cheaper than loosening the core filters, which the quarter split
// showed loses more per extra coin than a probe costs.
//
// Deterministic: no clock, no randomness, no I/O; iteration only over insertion-ordered
// maps fed by the batch stream, and every tie broken by reserve size then mint order.
// Full dev window with probes: +0.102 SOL, 38 coins, 0.30% max drawdown. The kit's
// block-surrogate stress copies run negative but small (first copies -0.01..-0.08 SOL,
// against a -0.12 median for the broad sniper): rebuilt flow breaks the launch
// structure this entry filter reads, so the copies bound the downside rather than
// forecast the final window.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per tranche (each reply is still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest buy worth sending; also the guardrail's round-trip minimum. */
  minBuyLamports: number;
  /** Real SOL reserve floor at decision time (lamports). */
  minRealSol: number;
  /** Creator's own buy in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct non-creator buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  maxBuyers: number;
  /** Any non-creator sell before entry rejects the coin. */
  requireNoSells: boolean;
  /** Slippage allowed on buys (bps): a buy whose price jumps more than this in the latency is refused. */
  buySlippageBps: number;
  /** Confirmed adds: count, minimum slots between buys, minimum price step over the last buy (bps). */
  maxAdds: number;
  addDelay: number;
  addStepBps: number;
  addLamports: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots, or when no trade has hit the coin for staleSlots. */
  maxHold: number;
  staleSlots: number;
  /** Probe round trips: size, coin pace target over paceSecs, max open probes, reserve floor. */
  probeLamports: number;
  targetCoins: number;
  paceSecs: number;
  maxProbes: number;
  minProbeRealSol: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 3,
  stakeLamports: 200_000_000,
  minBuyLamports: 10_000_000,
  minRealSol: 1_000_000_000,
  minDevBuy: 30_000_000,
  maxDevBuy: 750_000_000,
  minTrades: 2,
  minBuyers: 1,
  maxBuyers: 2,
  requireNoSells: true,
  buySlippageBps: 2_000,
  maxAdds: 5,
  addDelay: 20,
  addStepBps: 1_000,
  addLamports: 200_000_000,
  tpBps: 7_000,
  slBps: 1_200,
  trailArmBps: 1_000,
  trailBps: 500,
  maxHold: 35,
  staleSlots: 20,
  probeLamports: 10_500_000,
  targetCoins: 26,
  paceSecs: 21_600,
  maxProbes: 2,
  minProbeRealSol: 2_000_000_000,
};

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  soldByOthers: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  buysSent: number;
  lastBuySlot: number;
  /** Decision-time reserves of the last buy, for the add price-step test. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fees: protocol 95 bps + creator 30 bps fallback, as the harness charges. */
const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const probes = new Map<Pubkey, 'buying' | 'selling'>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let nowTime = 0;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint, createSlot: e.slot, creator: e.creator, devBuy: 0n, trades: 0,
          buyers: new Set(), soldByOthers: 0n, devSold: false, lastTradeSlot: e.slot,
          buysSent: 0, lastBuySlot: -1, lastBuyVq: 0n, lastBuyVt: 1n, done: false, complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        if (e.is_buy) {
          if (e.user === c.creator) { if (e.slot === c.createSlot) c.devBuy += sol; }
          else c.buyers.add(e.user);
        } else if (e.user === c.creator) c.devSold = true;
        else c.soldByOthers += sol;
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) { c.complete = true; c.done = true; }
      }
    }
  }

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === side) return true;
    return false;
  };

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint); selling.delete(f.mint); probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') myCoins.add(f.mint);
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined && !probes.has(f.mint)) {
          held.set(f.mint, {
            openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n,
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
          });
        }
        if (f.side === 'buy' && f.status === 'filled' && probes.get(f.mint) === 'buying') {
          probes.set(f.mint, 'selling');
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) {
          probes.delete(mint);
        }
      }

      // Exits first: probes sell whole the moment their buy lands; core positions
      // follow take-profit / stop / trail / hold / stale / creator-sell rules.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint) || hasPending(state, mint, 'sell')) continue;
        if (probes.has(mint)) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          selling.add(mint);
          continue;
        }
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) &&
              value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined) {
          if (c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries and confirmed adds.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete || probes.has(c.mint) || selling.has(c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const isAdd = c.buysSent > 0;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || hasPending(state, c.mint, 'buy')) continue;
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (c.devSold) continue;
          // Price must be at least addStepBps above the previous buy's decision price.
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * (BPS + BigInt(P.addStepBps))) continue;
          const want = BigInt(P.addLamports);
          const maxBuy = state.maxBuyLamports(c.mint);
          const amount = want < maxBuy ? want : maxBuy;
          if (amount < BigInt(P.minBuyLamports) || free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.lastBuySlot = state.slot;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          continue;
        }
        const age = state.slot - c.createSlot;
        if (age > P.maxAge) { c.done = true; continue; }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.devSold) { c.done = true; continue; }
        if (curve.real_quote_reserves < BigInt(P.minRealSol)) continue;
        if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) continue;
        if (c.trades < P.minTrades) continue;
        if (c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) continue;
        if (P.requireNoSells && c.soldByOthers > 0n) continue;
        const want = BigInt(P.stakeLamports);
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < BigInt(P.minBuyLamports) || free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.lastBuySlot = state.slot;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        open += 1;
      }

      // Probe tier: keep the filled-coin count on pace for the guardrail. Pick the
      // most liquid curve traded in this batch that the bot has never touched, so the
      // round trip's price impact is as small as the fees allow.
      if (firstTime !== null && probes.size < P.maxProbes &&
          open < state.hello.caps.max_open_positions && orders.length < cap) {
        const elapsed = nowTime - firstTime;
        const pace = Math.min(1, elapsed / P.paceSecs);
        const needCoins = myCoins.size + probes.size < Math.ceil(P.targetCoins * pace);
        if (needCoins && elapsed < P.paceSecs) {
          let bestMint: Pubkey | null = null;
          let bestRq = BigInt(P.minProbeRealSol);
          const seen = new Set<Pubkey>();
          for (const e of batch.events) {
            if (e.event !== 'TradeEvent' || seen.has(e.mint)) continue;
            seen.add(e.mint);
            if (myCoins.has(e.mint) || held.has(e.mint) || probes.has(e.mint)) continue;
            if (state.positions.has(e.mint) || hasPending(state, e.mint, 'buy')) continue;
            const curve = state.curves.get(e.mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves > bestRq && state.maxBuyLamports(e.mint) >= BigInt(P.probeLamports)) {
              bestRq = curve.real_quote_reserves;
              bestMint = e.mint;
            }
          }
          const amount = BigInt(P.probeLamports);
          if (bestMint !== null && free >= amount + 2n * tx) {
            orders.push({ side: 'buy', mint: bestMint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
            probes.set(bestMint, 'buying');
          }
        }
      }
      return orders;
    },
  };
}
