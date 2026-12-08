// BTC Ledger bot: hold-core trend trader.
//
// Idea: BTC is the home currency and the score is final BTC times (1 - worst
// drawdown), so the default is to sit in BTC. The bot only steps into ETH, SOL
// or RAY when that asset shows a confirmed uptrend against BTC, it buys in
// slices, it exits in full on a trend break or a trailing stop, and a
// drawdown guard liquidates everything and pauses new entries after a sharp
// fall. Every trade pays 0.3%, so entries demand a real edge (momentum well
// above the fee) and the bot never churns on single-candle noise.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per line on stdin,
// exactly one JSON decision per line on stdout, then stdin closes and the bot
// exits. Prices are decimal integer strings in pBTC per whole unit. A buy or
// sell of N percent spends/sells floor(E * N / 100) of total holdings E and
// fills at the asset's next candle open with a 0.3% fee. Any answer that is
// not a well-formed decision counts as a hold.
//
// The bot keeps its own ledger (BTC balance plus positions, in exact BigInt)
// so it knows E, its equity peak and its drawdown at every line, mirroring
// the replay's fill rules: a pending order fills only when this asset's next
// line closes exactly one step (15 minutes) later, at that candle's open.

const STEP_MS = 15 * 60_000;

// --- Tunable strategy parameters (see STRATEGY.md for the reasoning). ---
const EMA_FAST = 6; // 6 candles = 1.5 h
const EMA_SLOW = 18; // 18 candles = 4.5 h
const MOM_LOOKBACK = 12; // 12 candles = 3 h
const MOM_ENTER = 0.015; // enter only on a 3 h rise above 1.5% (fee is 0.3%)
const MOM_EXIT = -0.01; // exit in full on a 3 h fall below -1%
const EMA_GAP = 0.002; // fast EMA must clear slow EMA by 0.2% to confirm
const BUY_PCT = 25; // first slice: 25% of total holdings
const MAX_ASSET_PCT = 50; // never more than half of holdings in one asset
const ADD_MIN_STEPS = 8; // at least 2 h between slices into the same asset
const TRAIL_STOP = 0.03; // sell all when a position falls 3% from its peak
const DD_GUARD = 0.04; // liquidate all and pause buys after a 4% drawdown
const PANIC_COOLDOWN_STEPS = 48; // 12 h pause after the guard fires
const EXIT_COOLDOWN_STEPS = 6; // 1.5 h pause before re-entering an exited asset
const WARMUP = 24; // candles before the slow EMA is trusted

const HOLD = { action: 'hold' } as const;
const START_BTC = 1_000_000_000_000n; // 1.0 BTC in pBTC
const FEE_NUM = 9970n; // 0.3% fee: keep 9970 / 10000
const SCALE = 1_000_000_000_000n; // 10^12, pBTC per BTC / units per whole asset

function floorDiv(a: bigint, b: bigint): bigint {
  return a / b; // BigInt division floors for non-negative values; all ours are.
}

function valueOf(qty: bigint, price: bigint): bigint {
  return floorDiv(qty * price, SCALE);
}

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  spend: bigint; // buy: pBTC spent at fill; sell: pBTC value sold at decision
  qty: bigint; // sell: units to sell (0 until computed); buy: 0
}

interface AssetState {
  closes: number[]; // close prices as floats, for indicator math only
  emaFast: number | null;
  emaSlow: number | null;
  lastClose: bigint; // latest close, exact
  posQty: bigint; // units held, in 10^-12 units
  posPeak: bigint; // peak marked value of the position, in pBTC
  pending: Pending | null;
  lastBuyStep: number;
  cooldownUntilStep: number;
}

const assets = new Map<string, AssetState>();
let btc = START_BTC;
let peakE = START_BTC;
let panicUntilStep = -1;
let step = -1;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = {
      closes: [],
      emaFast: null,
      emaSlow: null,
      lastClose: 0n,
      posQty: 0n,
      posPeak: 0n,
      pending: null,
      lastBuyStep: -1,
      cooldownUntilStep: -1,
    };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings E: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.posQty > 0n && s.lastClose > 0n) e += valueOf(s.posQty, s.lastClose);
  }
  return e;
}

/** Reserved pBTC of buy orders still waiting to fill. */
function reservedBuys(): bigint {
  let r = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') r += s.pending.spend;
  }
  return r;
}

/**
 * Settle the pending order of this asset against this candle: it filled at
 * this candle's open only when this line is exactly one step after the
 * decision; a later line means the asset had no candle at the next step and
 * the order was rejected. Mirrors the replay's fill rules exactly.
 */
function settlePending(s: AssetState, open: bigint, t: number): void {
  const p = s.pending;
  s.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) return; // rejected: no candle at the next step
  if (p.side === 'buy') {
    const qty = floorDiv(floorDiv(p.spend * FEE_NUM, 10_000n) * SCALE, open);
    if (qty === 0n) return; // rejected at the fill: no BTC moves
    btc -= p.spend;
    s.posQty += qty;
    s.posPeak = valueOf(s.posQty, s.lastClose);
  } else {
    const qty = p.qty > s.posQty ? s.posQty : p.qty;
    if (qty === 0n) return; // rejected: nothing left to sell
    const proceeds = floorDiv(valueOf(qty, open) * FEE_NUM, 10_000n);
    btc += proceeds;
    s.posQty -= qty;
    if (s.posQty === 0n) s.posPeak = 0n;
  }
}

function ema(prev: number | null, price: number, period: number): number {
  if (prev === null) return price;
  const k = 2 / (period + 1);
  return price * k + prev * (1 - k);
}

/**
 * The decision for one candle line. Malformed lines (never sent by the
 * replay) are answered hold so the bot stays in lockstep whatever comes.
 */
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
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tNum = t as number;
  const stepNow = Math.floor(tNum / STEP_MS);
  if (stepNow > step) step = stepNow;
  const s = stateFor(asset as string);
  const openB = BigInt(open);
  const closeB = BigInt(close);

  // First settle this asset's pending order at this candle's open.
  settlePending(s, openB, tNum);
  s.lastClose = closeB;

  // Indicators on closes (floats; ratios are what matters, and pBTC values
  // are far below 2^53, so a double holds them with room to spare).
  const price = Number(closeB);
  s.closes.push(price);
  if (s.closes.length > 64) s.closes.shift();
  s.emaFast = ema(s.emaFast, price, EMA_FAST);
  s.emaSlow = ema(s.emaSlow, price, EMA_SLOW);

  // Equity, peak and drawdown from the bot's own ledger.
  const e = totalHoldings();
  if (e > peakE) peakE = e;
  const drawdown = peakE > 0n ? Number(peakE - e) / Number(peakE) : 0;

  // Drawdown guard: liquidate everything and pause new entries.
  if (drawdown > DD_GUARD && panicUntilStep < step) {
    panicUntilStep = step + PANIC_COOLDOWN_STEPS;
  }
  const panicking = step <= panicUntilStep;

  // Position value now, and its peak since entry, for the trailing stop.
  const posValue = s.posQty > 0n ? valueOf(s.posQty, closeB) : 0n;
  if (posValue > s.posPeak) s.posPeak = posValue;

  // Warm-up: no trusted slow EMA yet, and never trade while panicking on the
  // buy side. Exits still run below.
  const warmed = s.closes.length >= WARMUP;
  const fast = s.emaFast as number;
  const slow = s.emaSlow as number;
  const mom =
    s.closes.length > MOM_LOOKBACK
      ? price / s.closes[s.closes.length - 1 - MOM_LOOKBACK] - 1
      : 0;

  // --- Exits first: a held position is sold in full on any of these. ---
  if (s.posQty > 0n) {
    const trailHit = s.posPeak > 0n && posValue < (s.posPeak * BigInt(Math.round((1 - TRAIL_STOP) * 1_000_000))) / 1_000_000n;
    const trendBroken = warmed && fast < slow;
    const momentumDead = warmed && mom < MOM_EXIT;
    if (panicking || trailHit || trendBroken || momentumDead) {
      // Sell 100%: ask for the whole of total holdings, which is at least
      // the whole position, so the replay closes the position in full.
      const sellValue = e;
      const qty = floorDiv(sellValue * SCALE, closeB);
      s.pending = { side: 'sell', t: tNum, spend: sellValue, qty };
      s.cooldownUntilStep = step + EXIT_COOLDOWN_STEPS;
      return { action: 'sell', pct: 100 };
    }
    // Held and healthy: fall through to the add-on check below, which may
    // buy one more slice while the uptrend holds and the asset stays under
    // its cap; otherwise it holds.
  }

  // --- Entries: only on a confirmed uptrend, in slices, fee-aware. ---
  if (!warmed || panicking) return HOLD;
  if (step < s.cooldownUntilStep) return HOLD;
  if (s.pending !== null) return HOLD; // an order is already waiting to fill
  const uptrend = fast > slow * (1 + EMA_GAP);
  const strong = mom > MOM_ENTER;
  const candleUp = closeB > openB;
  if (!uptrend || !strong || !candleUp) return HOLD;

  // Slice size: 25% of total holdings, but never over half of holdings in
  // one asset and never more BTC than the balance can cover.
  const spend = floorDiv(e * BigInt(BUY_PCT), 100n);
  const freeBtc = btc - reservedBuys();
  if (spend <= 0n || spend > freeBtc) return HOLD;
  if (posValue + spend > floorDiv(e * BigInt(MAX_ASSET_PCT), 100n)) return HOLD;
  if (s.lastBuyStep >= 0 && step - s.lastBuyStep < ADD_MIN_STEPS) return HOLD;
  s.pending = { side: 'buy', t: tNum, spend, qty: 0n };
  s.lastBuyStep = step;
  return { action: 'buy', pct: BUY_PCT };
}

/** Every line of stdin, split on "\n" alone and decoded as UTF-8. */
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

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per
  // line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
