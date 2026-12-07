# BTC Ledger — trend-following bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/q2457286086-sys/makefun-btc-ledger-20261207/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/q2457286086-sys/makefun-btc-ledger-20261207/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for make.fun's **BTC Ledger: Trade 14 Assets, Keep the Most BTC**
(`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC
on 15-minute candles, paying a 0.3% fee per trade. It is scored on final BTC
times one minus its worst drawdown, so it is built to ride real trends and
sit out noise: it only buys when at least two of the three assets trend up
together, and it sells everything — and stops buying — when its portfolio
drawdown hits 2.5%.

## Run

```sh
node main.ts
```

Reads JSON candle lines on stdin, answers each with exactly one JSON
decision line on stdout, exits when stdin closes. Node 22, no dependencies,
deterministic: the same input always produces the same decisions.

## Files

- `main.ts` — the bot
- `STRATEGY.md` — how it decides, in detail
- `LICENSE` — MIT

## Practice-window backtest

On the kit's practice window (2026-12-01T00:15Z → 2026-12-04T00:00Z, 288 steps):

| entry | final BTC | worst drawdown | score | trades |
| --- | --- | --- | --- | --- |
| this bot | 1.0566 | 1.78% | **1.0377** | 3 |
| hold baseline | 1.0000 | 0.00% | 1.0000 | 0 |
| momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |

The backtest replays the exact integer rules (fills at the next open, 0.3%
fee, positions marked at the latest close, final liquidation at the latest
close with fee). On synthetic stress windows — the practice window run
backwards, a zero-drift shuffled window, a smooth −9% drift — the bot makes
zero trades and keeps exactly 1.0000 BTC: it does not chase noise.
