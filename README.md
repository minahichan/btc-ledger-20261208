[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/minahichan/btc-ledger-20261208/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/minahichan/btc-ledger-20261208/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
# BTC Ledger — hold-core trend bot

Entry for the make.fun bounty **"BTC Ledger: Trade 14 Assets, Keep the Most
BTC"** (`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

A trading bot that starts with 1.0 BTC of paper money and trades ETH, SOL and
RAY against BTC on 15-minute candles, paying a 0.3% fee per trade. It is scored
on the BTC it finishes with times (1 − worst drawdown).

## How it works

- **Default: hold BTC.** The score punishes drawdowns, so the bot sits in BTC
  unless an asset shows a confirmed uptrend.
- **Enter in slices:** fast EMA (6 candles) above slow EMA (18 candles) by
  0.2%, 3-hour momentum above +1.5%, and a rising candle — then buy 25% of
  total holdings, at most 50% in one asset.
- **Exit in full:** trend break, momentum below −1%, or a 3% trailing stop.
- **Drawdown guard:** a 4% fall from the equity peak liquidates everything
  and pauses new buys for 12 hours.

See [STRATEGY.md](STRATEGY.md) for the full reasoning, parameters and the
practice-window result.

## Run it

The bot speaks the `agent-fun/btc-ledger/v1` line protocol: one JSON candle
per line on stdin, exactly one JSON decision per line on stdout.

```sh
node main.ts
```

It needs no dependencies, no network and no configuration. It is
deterministic: the same candles always give the same decisions.

Grade it locally against the kit's practice window with the kit's CLI:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process --worktree
```

## Practice-window result (dev, 1–4 Dec 2026)

Score **1.017409 BTC** — final 1.032844 BTC, worst drawdown 1.4944%,
15 trades, 0 rejected decisions.
