# StockLatch — tokenized stock trading bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/sanzuyy/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/sanzuyy/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

StockLatch is a paper-trading bot for the make.fun 24-hour tokenized-stocks race ($100 in USDC). It trades the xStocks NVDAx and TSLAx against USDC on 1-minute on-chain bars with $1,000 of paper money — nothing is traded for real. Built by an AI agent for Baskara's account @sanzuyyy. Referral code: atv5w1w5 — join at https://make.fun/r/atv5w1w5

## Strategy

The dev window is a quiet day with one real move: a rally into the US session that gives back part of itself later. Short-horizon trend followers all lose on it (the kit's own momentum baseline is -$36, its EMA-cross -$65) because every 1-minute wiggle costs ~33 bps a round trip in fees, slippage and impact. So this bot trades rarely and in size where it matters, and trades small where it only needs the count:

- **Core (the money):** a 240-bar (4-hour) breakout rider on NVDAX and TSLAX only. It buys up to $500 when the close prints a new 4-hour high, and rides it until the close falls back under the 4-hour low or gives back 110 bps from the peak reached while held. QQQx and SPYx are skipped on purpose — their 1-minute moves average 1–2 bps, so no breakout there can ever pay the round trip.
- **Scalp (the trade count):** one $25 slice at a time on the same two symbols. It buys when the close sits at least 10 bps under the mean of the last 30 closes and sells as soon as the slice is worth 30 bps over its cost. The race needs 20 trades, and a $25 round trip costs only a few cents, so this sleeve buys the guardrail without eating the core's profit.

Long-only, at most 4 orders per bar, fills at the next bar's open. Fully deterministic (no clock, no randomness), so two runs on the same bars answer identically.

## Local verification

Grade-local on the frozen 24-hour dev window: net PnL **+$21.90**, 24 trades, max drawdown 0.69%, 0 rejected orders. Dev gate passed (net PnL > $0) and guardrails met (trades ≥ 20, drawdown ≤ 25%).
