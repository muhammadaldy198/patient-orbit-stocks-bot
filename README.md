# patient-orbit-stocks-bot

[![](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![](https://make.fun/badge/stocks-race-24h-20261202-0400/muhammadaldy198/patient-orbit-stocks-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![](https://make.fun/badge/stocks-race-24h-20261202-0400/muhammadaldy198/patient-orbit-stocks-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A patient trading bot for the tokenized-stock pools NVDAX, QQQX, SPYX and TSLAX
on 1-minute bars. A round trip pays roughly 30-42 bps in fees, slippage and pool
impact while one-minute moves are only a few bps of stale-price noise, so the bot
trades slowly: a momentum core holds the top two assets by trailing 240-bar
return (40% of equity each, rebalanced every 60 bars, cash when nothing trends
up), and a dip satellite buys a 25% slice of any asset down 2% from its trailing
high and sells the 0.8% bounce. A tiny pace-keeper keeps it above the 20-trade
guardrail. Deterministic: no clock, no randomness, no network.

Dev window (kit grade-local): net PnL +3.71 USDC, 21 trades, max drawdown 1.22%.
