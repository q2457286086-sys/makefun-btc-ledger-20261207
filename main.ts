// BTC Ledger bot: slow EMA-crossover trend follower with a portfolio gate,
// trailing stop and a drawdown guard.
//
// How it decides (see STRATEGY.md for the full write-up):
//   - Per asset, EMA(6) vs EMA(18) on closes quoted in BTC. It buys 33% of
//     total holdings when its fast EMA is 0.8% above its slow EMA AND at
//     least two of the three assets show the same up-trend (the gate keeps
//     it out of flat, noisy markets). It sells everything when its fast EMA
//     falls 0.6% below its slow EMA, when two or more assets turn down, or
//     when the close falls 5% below the highest close since entry.
//   - A portfolio drawdown guard sells everything and pauses buying while
//     total holdings sit 2.5% or more below their running peak, resuming
//     once the drawdown is back under 1%.
//   - No buys in the first 24 steps (EMAs warming up) or the last 8 steps
//     (orders there would never fill), and no re-buy within 8 steps of a
//     sell of the same asset.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…",
//     "close":"…","volume":"0"}; prices are decimal integer strings in
//     pBTC (10^-12 BTC) per whole unit; one line per asset per 15-minute
//     step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} |
//     {"action":"sell","pct":N} (N a whole number 20..100).
//   - Read lines until end of input, then exit.
//
// Ledger: the bot mirrors the replay engine's integer math exactly, so its
// own balance / positions / total holdings match the engine's (fills happen
// at the next candle's open, 0.3% fee, floored per the rules). Money is
// BigInt throughout; only the EMA ratios and the drawdown fraction are
// floating point, and the whole run is a pure function of the input lines:
// no randomness, no clock, no I/O besides stdin/stdout.

const STEP_MS = 15 * 60 * 1000;
const TOTAL_STEPS = 288; // the window is 288 fifteen-minute steps
const START_PBTC = 1000000000000n;
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000 of the gross
const SCALE = 1000000000000n; // 10^12: pBTC per BTC, and 10^-12 units per qty

// Strategy parameters (chosen on the practice window, kept round and few).
const FAST_SPAN = 6;
const SLOW_SPAN = 18;
const BUY_MARGIN = 0.008; // fast must beat slow by 0.8% to buy
const EXIT_MARGIN = 0.006; // fast 0.6% below slow to sell
const BUY_PCT = 33; // % of total holdings per buy
// Revision (2026-12-07): 30 -> 33. The cross-asset gate only ever fires on a
// synchronised trend, and on the practice window the bot's only deployment was
// the late rally (steps 232-234), where 30% left 10% of holdings idle in cash
// for the whole move. 33% x 3 assets = 99% deployed in that confirmed trend,
// while the 2.5% drawdown guard and 5% trailing stop still cap the downside.
// Measured on the practice window: score 1,037,749,159,818 -> 1,041,534,625,631
// pBTC (final 1.056568 -> 1.062225 BTC, drawdown 1.7811% -> 1.9478%, same 3
// trades at the same steps). Stress windows unchanged: reversed, zero-drift
// shuffled and smooth -9% drift all still score exactly 1.0000 with 0 trades.
// Looser entry margins (0.6%/0.3%) were tested and REJECTED: they scored
// higher on practice but traded 8-12 times on the flat/downtrend stress
// windows, i.e. they chase noise. The balance check below still prevents any
// over-spend, so if a third 33% buy ever does not fit, the bot just holds.
const GATE = 2; // assets that must agree before any buy / portfolio sell
const WARMUP_STEPS = 24;
const LAST_NO_BUY = 8; // no buys in the final 8 steps
const COOLDOWN_STEPS = 8; // no re-buy within 8 steps of a sell
const STOP_PCT = 0.05; // trailing stop: 5% below the peak since entry
const DD_GUARD = 0.025; // sell all + pause buys at 2.5% portfolio drawdown
const DD_RESUME = 0.01; // resume buying once drawdown is back under 1%

const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];
type Side = 'buy' | 'sell';

interface AssetState {
  emaFast: number | null;
  emaSlow: number | null;
  held: boolean;
  pending: { side: Side; t: number; spend: bigint; qty: bigint } | null;
  entryPeak: number; // highest close seen while holding, in pBTC (float)
  lastSellStep: number;
}

const states = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  states.set(a, {
    emaFast: null,
    emaSlow: null,
    held: false,
    pending: null,
    entryPeak: 0,
    lastSellStep: -1e9,
  });
}

let balance = START_PBTC;
const positions = new Map<Asset, bigint>([
  ['ETH', 0n],
  ['SOL', 0n],
  ['RAY', 0n],
]);
const latestClose = new Map<Asset, bigint>();
let equityPeak = START_PBTC;
let paused = false;
let firstT: number | null = null;

const value = (qty: bigint, price: bigint): bigint => (qty * price) / SCALE;

function totalHoldings(): bigint {
  let e = balance;
  for (const a of ASSETS) {
    const q = positions.get(a)!;
    const c = latestClose.get(a);
    if (q > 0n && c !== undefined) e += value(q, c);
  }
  return e;
}

/** One JSON object per line, split on "\n" alone; every line is answered. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

const HOLD = { action: 'hold' } as const;

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const tNum = t as number;
  const openBi = BigInt(open);
  const closeBi = BigInt(close);
  const closeNum = Number(closeBi);
  const st = states.get(a)!;
  if (firstT === null) firstT = tNum;
  const stepIdx = Math.floor((tNum - firstT) / STEP_MS);

  // A pending order decided on this asset's previous line filled at this
  // candle's open only when this is the very next step; a later line means
  // the asset had no candle at the next step and the order was rejected.
  if (st.pending !== null) {
    const p = st.pending;
    if (tNum === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const qty = (((p.spend * FEE_NUM) / 10000n) * SCALE) / openBi;
        if (qty > 0n) {
          balance -= p.spend;
          positions.set(a, positions.get(a)! + qty);
          st.held = true;
          st.entryPeak = closeNum;
        } else {
          st.held = false; // rejected at the fill: quantity floored to 0
        }
      } else {
        const held = positions.get(a)!;
        if (p.qty > 0n && held > 0n) {
          const qty = p.qty < held ? p.qty : held;
          balance += (value(qty, openBi) * FEE_NUM) / 10000n;
          positions.set(a, held - qty);
        }
        st.held = false;
      }
    }
    st.pending = null;
  }

  latestClose.set(a, closeBi);

  // EMAs on the close, seeded with the first close seen.
  const aFast = 2 / (FAST_SPAN + 1);
  const aSlow = 2 / (SLOW_SPAN + 1);
  st.emaFast = st.emaFast === null ? closeNum : aFast * closeNum + (1 - aFast) * st.emaFast;
  st.emaSlow = st.emaSlow === null ? closeNum : aSlow * closeNum + (1 - aSlow) * st.emaSlow;
  if (st.held) st.entryPeak = Math.max(st.entryPeak, closeNum);

  // Portfolio drawdown guard, on the bot's own (exact) total holdings.
  const equity = totalHoldings();
  if (equity > equityPeak) equityPeak = equity;
  const drawdown = 1 - Number(equity) / Number(equityPeak);
  if (drawdown >= DD_GUARD) paused = true;
  else if (drawdown <= DD_RESUME) paused = false;

  // How many assets show an up-trend / down-trend right now (other assets'
  // EMAs are one step stale here, which is fine: the count is only a gate).
  let nUp = 0;
  let nDown = 0;
  for (const x of ASSETS) {
    const s = states.get(x)!;
    if (s.emaFast === null || s.emaSlow === null) continue;
    if (s.emaFast > s.emaSlow * (1 + BUY_MARGIN)) nUp++;
    if (s.emaFast < s.emaSlow * (1 - EXIT_MARGIN)) nDown++;
  }

  const sellAll = (): object => {
    const held = positions.get(a)!;
    if (held <= 0n) return HOLD;
    const qty = (equity * SCALE) / closeBi; // floor(E * 100/100) worth, capped
    const sellQty = qty < held ? qty : held;
    if (sellQty <= 0n) return HOLD;
    st.pending = { side: 'sell', t: tNum, spend: 0n, qty: sellQty };
    st.lastSellStep = stepIdx;
    return { action: 'sell', pct: 100 };
  };

  if (paused) {
    if (st.held) return sellAll();
    return HOLD;
  }
  if (stepIdx < WARMUP_STEPS) return HOLD;

  const fast = st.emaFast!;
  const slow = st.emaSlow!;
  if (st.held) {
    if (closeNum < st.entryPeak * (1 - STOP_PCT)) return sellAll();
    if (fast < slow * (1 - EXIT_MARGIN) || nDown >= GATE) return sellAll();
    return HOLD;
  }
  if (stepIdx >= TOTAL_STEPS - LAST_NO_BUY) return HOLD;
  if (stepIdx - st.lastSellStep < COOLDOWN_STEPS) return HOLD;
  if (fast > slow * (1 + BUY_MARGIN) && nUp >= GATE) {
    const spend = (equity * BigInt(BUY_PCT)) / 100n;
    let reserved = 0n;
    for (const x of ASSETS) {
      const p = states.get(x)!.pending;
      if (p !== null && p.side === 'buy') reserved += p.spend;
    }
    // Pending buys of other assets have already filled in the replay, so
    // their spends are already out of the balance; counting them as
    // reserved keeps this check exact on both sides of the ledger.
    if (spend > balance - reserved) return HOLD;
    if (spend <= 0n) return HOLD;
    st.pending = { side: 'buy', t: tNum, spend, qty: 0n };
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
