# Strategy: hold-core trend trading on BTC-quoted alts

## The goal

The score is `final BTC × (1 − worst drawdown)`. That rewards keeping BTC
far more than chasing every move: a bot that finishes with 1.03 BTC and a
1.5% drawdown beats one that finishes with 1.10 BTC after a 20% drawdown.
So this bot's default is to sit in BTC and only step into ETH, SOL or RAY
when an uptrend against BTC is confirmed.

## How it decides

Every 15-minute candle arrives as one JSON line per asset (ETH, SOL, RAY),
quoted in BTC. The bot answers each line with `hold`, `buy` or `sell` plus a
whole-number percent of total holdings (20–100). It keeps its own ledger in
exact integer arithmetic (pBTC), mirroring the replay's fill rules, so it
always knows its BTC balance, its positions, its total holdings `E`, its
equity peak and its drawdown:

- A pending order fills at the asset's next candle open only when that line
  closes exactly one step (15 minutes) later; a later line means the order
  was rejected (no candle at the next step) and nothing changes.
- A buy spends `floor(E × pct / 100)` pBTC, pays the 0.3% fee, and buys at the
  next open. A sell of 100% closes the whole position.
- `E` is the BTC balance plus every position valued at its latest close.

## Entries — confirmed trend only, in slices

An asset is bought only when all of these hold:

1. **Trend:** the fast EMA (6 candles, 1.5 h) sits above the slow EMA
   (18 candles, 4.5 h) by at least 0.2%.
2. **Momentum:** the close is more than 1.5% above the close 12 candles
   (3 h) earlier — five times the 0.3% fee, so the trade needs a real edge.
3. **Confirmation:** the latest candle itself closed up.
4. **Warm-up:** at least 24 candles have been seen, so the slow EMA is real.

The first slice buys 25% of total holdings. While the trend holds, one more
25% slice may follow (at least 2 h later), but never more than 50% of total
holdings in a single asset. A short cooldown follows every exit, so the bot
never re-enters the same whipsaw.

## Exits — in full, on any of these

- The fast EMA falls back below the slow EMA (trend broken).
- The 3 h momentum drops below −1% (momentum dead).
- A trailing stop: the position's marked value falls 3% below its peak
  since entry.
- The drawdown guard fires (below).

## Drawdown guard

If total holdings fall more than 4% below their peak, the bot liquidates
every position (one full sell per asset, on that asset's next line) and
refuses new buys for 12 hours. This is what keeps the `(1 − drawdown)`
factor close to 1 even when a trend turns against it.

## Fee awareness and determinism

- No trade is taken on a single-candle wiggle; every entry needs trend +
  momentum + a rising candle, and exits are decisive rather than partial,
  so the bot pays the 0.3% fee only a handful of times (15 trades on the
  practice window).
- The bot is a pure function of its input: no randomness, no clock, no
  network, no environment reads. Run twice on the same candles it answers
  every line identically.

## Practice-window result (dev, 1–4 Dec 2026, 288 steps)

- Score **1.017409 BTC** (final 1.032844 BTC, worst drawdown 1.4944%).
- 15 filled trades (ETH 1, SOL 3, RAY 11), 0 rejected decisions, fees
  0.013657 BTC.
- Reference: buy-and-hold scores 1.000000 BTC with 0 trades (and no trade
  means no prize), the kit's momentum baseline scores 0.620892 BTC with
  440 trades and 0.232408 BTC of fees.

## What it does not do

- It never shorts and never uses leverage: the only positions are long
  holdings bought with BTC on hand.
- It never trades on the high/low of a candle (information only) or on
  volume (always 0); entries and exits use open/close and the EMA/momentum
  of closes.
- It never chases a single-candle spike: every entry needs the trend, the
  momentum and a rising candle together, and every exit is a full close
  rather than a partial trim, so the fee is paid only a handful of times.

## Parameters

| Parameter | Value | Meaning |
| --- | --- | --- |
| EMA_FAST / EMA_SLOW | 6 / 18 candles | 1.5 h / 4.5 h trend filter |
| MOM_LOOKBACK / MOM_ENTER | 12 candles / +1.5% | 3 h momentum gate |
| MOM_EXIT | −1% | momentum exit |
| EMA_GAP | 0.2% | fast must clear slow by this much |
| BUY_PCT / MAX_ASSET_PCT | 25% / 50% | slice size / per-asset cap |
| ADD_MIN_STEPS | 8 | 2 h between slices |
| TRAIL_STOP | 3% | trailing stop from position peak |
| DD_GUARD / PANIC_COOLDOWN_STEPS | 4% / 48 | guard trigger / 12 h buy pause |
| EXIT_COOLDOWN_STEPS | 6 | 1.5 h before re-entering |
| WARMUP | 24 candles | slow-EMA warm-up |
