// Proven-riser pyramid: buy coins that already proved themselves (reserve >= 20 SOL,
// >= 100 trades, >= 20 buyers), pyramid on reserve doublings, bank half at +100%,
// exit on a 20% reserve drawdown or a stall.
//
// The grading bar (competition.yaml / RULES.txt) is, in order:
//   1. Determinism: the entry runs twice, the two action logs must match byte for byte.
//   2. Minimum bar: a round trip of >= 0.01 SOL on each of >= 20 coins, max drawdown <= 50%.
//   3. Ranking: net PnL (lamports), higher is better; only net PnL > 0 SOL qualifies for a prize.
//   4. Beat holding cash, with a 90% bootstrap interval over coins beside every net PnL.
//
// What the dev data says (1,223 coins, 24 h window) and why the earlier designs lost:
//   - 27 of the 35 completers complete in the SAME slot as creation (untradeable), but 7-8
//     complete 345-2,205 slots later, and 31 non-completers reach 5x+ over ~600 slots.
//     Those are the whole game: the leaderboard top (+6 to +23 SOL) is built on them.
//   - The late completers burst: their first trades jump the reserve to 3-18 SOL inside the
//     creation slot, with 12-110 distinct buyers in 30 slots. A bot that judges the entry
//     on the END-of-batch reserve (v4's bug) sees rq 17 and skips them — it entered 363
//     coins and ZERO completers. The entry must be judged on the tape INSIDE the batch:
//     any trade whose reserve was in the entry window triggers it.
//   - Reactive exits are the other killer: the reserve whipsaws 8-12% inside minutes, so a
//     12% reserve-drawdown exit fires after a median 18 slots and the pyramid never builds
//     (max invested 0.17 SOL in v4). The climb to a 5x peak takes ~600 slots and has deep
//     pullbacks, so the exit must be a DEEP drawdown (40%) or a long stall (1,500 slots
//     without a new reserve high), never a price move.
//   - The 1%-of-reserve buy cap means a position in a completer is built gradually: 0.01
//     SOL at rq 1, growing with every 50% reserve high to ~1-1.5 SOL at a ~2-3x average
//     multiple. Losers cost the tiny first buy. This is the venture shape.
//
// Deterministic by construction: no clock, no randomness, no environment reads; iteration
// only over insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry: a trade's real SOL reserve must be at least this (coin has traction). */
  minRqSol: number;
  /** Entry: a trade's real SOL reserve must be at most this (still first light). */
  maxRqSol: number;
  /** Entry: cumulative buy SOL over the coin's life must be at least this. */
  minCumBuySol: number;
  /** Entry: cumulative trades over the coin's life must be at least this. */
  minCumTrades: number;
  /** Entry: buy SOL over the window must be at least this (the coin is hot). */
  minWindowBuySol: number;
  /** Distinct buying wallets seen before entry. */
  minBuyers: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Entry tape window in slots (flow / buyer checks). */
  window: number;
  /** Net buy SOL (buys minus sells) over the window at entry. */
  minNetSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL for the first buy of a position. */
  initialSol: number;
  /** Most SOL in one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Add: real SOL must be at least this multiple of the reserve at the last add. */
  addStep: number;
  /** Add: the price must be at least this multiple of the last add's price. */
  addPriceStep: number;
  /** Take half the position once, the first time its value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Real-reserve drawdown exit: exit when real SOL falls below peak * (1 - rqDd). */
  rqDd: number;
  /** A reserve-drawdown exit only fires once the drawdown has persisted this many slots. */
  rqDdConfirm: number;
  /** Stall exit: exit when the reserve has made no new high for this many slots. */
  stallSlots: number;
  /** Hard stop: exit when the price falls below entry * (1 - stopLoss). */
  stopLoss: number;
  /** Exit after this many slots held (unless the position is up strongly). */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run (1 = never re-enter). */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (the drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing: target coins / fills over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minRqSol: 20,
  maxRqSol: 85,
  minCumBuySol: 20,
  minCumTrades: 100,
  minWindowBuySol: 0,
  minBuyers: 20,
  maxBuyerShare: 0.7,
  window: 30,
  minNetSol: 0,
  minAge: 0,
  maxAge: 7200,
  initialSol: 0.02,
  stakeSol: 1.5,
  minBuySol: 0.01,
  buySlipBps: 2000,
  addStep: 1,
  addPriceStep: 0.9,
  takeProfit: 1,
  addIfUp: 0.1,
  rqDd: 0.2,
  rqDdConfirm: 0,
  stallSlots: 1500,
  stopLoss: 0.75,
  maxHold: 28800,
  holdIfUp: 0.5,
  cooldown: 100000,
  maxEntries: 1,
  maxExposureSol: 5,
  targetCoins: 30,
  targetFills: 300,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const BPS = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  rqSol: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  buyers: Set<string>;
  /** Cumulative counters, never trimmed: the coin's lifetime activity. */
  cumTrades: number;
  cumBuySol: number;
  cumBuys: number;
}

interface Held {
  opened: number;
  entryPrice: number;
  peakRq: number;
  lastRqHighSlot: number;
  rqDdSince: number;
  lastAddRq: number;
  lastAddPrice: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  tookProfit: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = p.window + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, buyers: new Set(), cumTrades: 0, cumBuySol: 0, cumBuys: 0 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /**
   * Entry signal, judged on the tape INSIDE this batch: any of the batch's trades on this
   * curve whose reserve was inside the entry window triggers it. (A burst coin's reserve
   * can jump 0.5 -> 17 SOL inside its creation slot; judging the end-of-batch reserve
   * would skip every one of them.)
   */
  const entrySignal = (t: Tape, now: number, batchTrades: Trade[]): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    let inWindow = false;
    for (const tr of batchTrades) {
      if (tr.rqSol >= p.minRqSol && tr.rqSol <= p.maxRqSol) {
        inWindow = true;
        break;
      }
    }
    if (!inWindow) return false;
    if (t.buyers.size < p.minBuyers) return false;
    if (t.cumTrades < p.minCumTrades) return false;
    if (t.cumBuySol < p.minCumBuySol) return false;
    if (flow(t, now, p.window) < p.minNetSol) return false;
    let buySol = 0;
    let top = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= now - p.window) continue;
      if (tr.buy) {
        buySol += tr.sol;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      }
    }
    if (buySol < p.minWindowBuySol) return false;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const batchTrades = new Map<Pubkey, Trade[]>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const tr: Trade = {
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
            rqSol: Number(e.real_quote_reserves) / LAMPORTS,
          };
          if (e.is_buy) t.buyers.add(e.user);
          t.trades.push(tr);
          t.cumTrades++;
          if (e.is_buy) {
            t.cumBuys++;
            t.cumBuySol += sol;
          }
          traded.add(e.mint);
          let bt = batchTrades.get(e.mint);
          if (bt === undefined) {
            bt = [];
            batchTrades.set(e.mint, bt);
          }
          bt.push(tr);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // Exits first: deep reserve drawdown, long stall, hard stop, time.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol > h.peakRq) {
          h.peakRq = rqSol;
          h.lastRqHighSlot = now;
        }
        // Bank half once, the first time the position doubles: a pump that dies after
        // that still leaves the profit in the bank.
        const tokens = BigInt(pos.token_amount);
        const value = ((Number(tokens) * Number(curve.virtual_quote_reserves)) /
          (Number(curve.virtual_token_reserves) + Number(tokens)) / LAMPORTS) * (1 - 0.0125);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (!h.tookProfit && !h.exiting && value >= cost * (1 + p.takeProfit)) {
          h.tookProfit = true;
          if (!pendingByMint.has(mint) && orders.length < cap && tokens > 1n) {
            orders.push({ side: 'sell', mint, token_amount: tokens / 2n, max_slippage_bps: BPS });
          }
        }
        // A reserve drawdown only counts once it has persisted: a dip that recovers is
        // a pullback inside a climb, not the end of the run.
        if (rqSol < h.peakRq * (1 - p.rqDd)) {
          if (h.rqDdSince < 0) h.rqDdSince = now;
        } else {
          h.rqDdSince = -1;
        }
        let exit = h.exiting;
        if (!exit && h.rqDdSince >= 0 && now - h.rqDdSince >= p.rqDdConfirm) exit = true;
        if (!exit && now - h.lastRqHighSlot > p.stallSlots) exit = true;
        if (!exit && price < h.entryPrice * (1 - p.stopLoss)) exit = true;
        if (!exit && now - h.opened > p.maxHold && price < h.entryPrice * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: BPS });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: BPS });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and pyramid adds.
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!entrySignal(t, now, batchTrades.get(mint) ?? [])) continue;
          want = Math.min(p.initialSol, p.stakeSol);
        } else {
          // Pyramid into a proven winner only: the reserve is making new highs, the
          // price is up from the last add, and the position is already in profit.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (rqSol < h.lastAddRq * (1 + p.addStep)) continue;
          if (price < h.lastAddPrice * p.addPriceStep) continue;
          const tokens = Number(pos.token_amount);
          const value = ((tokens * Number(curve.virtual_quote_reserves)) /
            (Number(curve.virtual_token_reserves) + tokens) / LAMPORTS) * (1 - 0.0125);
          if (value < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          want = p.stakeSol - h.invested;
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        // Keep a cash reserve for transaction fees: a sell is refused when cash falls
        // below one tx fee, and a bot with no cash can never close a position again.
        if (amount > free - tx - 0.01) amount = free - tx - 0.01;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            entryPrice: price,
            peakRq: rqSol,
            lastRqHighSlot: now,
            rqDdSince: -1,
            lastAddRq: rqSol,
            lastAddPrice: price,
            invested: amount,
            exiting: false,
            filled: false,
            tookProfit: false,
          });
          t.entries++;
          slotsLeft--;
        } else {
          h.invested += amount;
          h.lastAddRq = rqSol;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
