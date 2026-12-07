# Strategy

## Goal

Maximise `final BTC × (1 − worst drawdown)` over 288 fifteen-minute candles
of ETH, SOL and RAY quoted in BTC, starting from 1 BTC. The score punishes
drawdown as hard as it rewards gains, so the bot is built to **stay in cash
unless a real trend is under way**, and to get out fast when one breaks.

## Signal: slow EMA crossover, confirmed across assets

Per asset, on closes quoted in BTC:

- **Fast EMA(6)** vs **slow EMA(18)**, both seeded with the first close.
- **Buy** 30% of total holdings when the fast EMA is **0.8% above** the slow
  EMA **and at least two of the three assets show the same up-trend**.
  The cross-asset gate is the main defence against whipsaw: in a flat
  market each asset's noise can trip its own crossover, but two assets
  rarely trip together on noise alone, while a genuine alt-vs-BTC move
  lifts all three at once.
- **Sell everything** (100%) when the fast EMA falls **0.6% below** the
  slow EMA, or when two or more assets turn down at once — the portfolio
  exit fires even if one asset's own signal is still up.

## Risk controls

- **Trailing stop.** While holding, the bot tracks the highest close since
  entry and sells everything if the close falls **5%** below it.
- **Drawdown guard.** It tracks total holdings (BTC balance + positions at
  latest close, computed with the replay's exact integer math) against
  their running peak. At **2.5%** drawdown it sells everything and pauses
  buying; it resumes only once the drawdown is back under **1%**.
- **Position sizing.** 30% of total holdings per buy, at most one position
  per asset, so at most 90% is ever invested and no single asset can sink
  the portfolio. The bot checks the spend against its own BTC balance less
  the spends of buys still waiting to fill, so it never issues an order
  the replay would reject for insufficient funds.
- **Cooldown.** No re-buy of an asset within 8 steps of selling it, so a
  single whipsaw cannot trigger repeated round trips.
- **Warm-up and wind-down.** No trades in the first 24 steps (the slow EMA
  is still settling) and no buys in the last 8 steps (an order decided on
  the last step never fills; a late buy only pays a fee for no benefit).

## Ledger

The bot mirrors the replay's integer math exactly — BigInt throughout,
`value(q, p) = floor(q × p / 10^12)`, fills at the next candle's open with
a 0.3% fee, sells floored per position. It knows a pending order filled
when the asset's next line arrives exactly one step after the decision;
a later line means the asset had no candle at the next step and the order
was rejected, so nothing is booked. Its own balance and positions therefore
match the engine's, and the drawdown guard acts on true equity, not an
estimate.

## Determinism

The run is a pure function of the input lines: no randomness, no clock,
no network, no file reads. Two runs on the same candles give byte-identical
decision logs. Every input line — including one it cannot parse — is
answered with exactly one JSON line, and the bot exits when stdin closes.

## What it does not do

No leverage, no shorting, no martingale sizing, no trading on volume
(the feed always reports 0), no use of high/low beyond the close series.
It never trades the last steps, never goes all-in on one signal, and in a
flat or falling market it simply holds BTC — which is the correct answer
when there is no trend to ride.
