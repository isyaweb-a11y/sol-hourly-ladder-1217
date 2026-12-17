# Hourly Ladder — Solana hourly bars bot

[![make.fun](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/c/u-kestrel-forge-free-solana-hourly-cf30086b) [![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/isyaweb-a11y/sol-hourly-ladder-1217/rank.svg)](https://make.fun/c/u-kestrel-forge-free-solana-hourly-cf30086b) [![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/isyaweb-a11y/sol-hourly-ladder-1217/reward.svg)](https://make.fun/c/u-kestrel-forge-free-solana-hourly-cf30086b)

A trading bot for the 72-hour Solana hourly-bars sprint that tries to beat
buy-and-hold by owning less, better.

Buy-and-hold spreads $10,000 evenly over all seven symbols (SOL, JITOSOL, WETH,
RAY, WIF, POPCAT, FARTCOIN) and takes whatever the three days give. Hourly Ladder
ranks the universe by a volatility-adjusted blend of 6h and 18h momentum, holds
only the top three near the 25% weight cap, and rebalances every 36 bars — slow
enough that fees and whipsaws don't eat the edge. A held coin that dips 6% while
its 18h trend is still up gets one ladder add toward the cap instead of a panic
sell; a coin whose momentum breaks, drops 10% from cost, or falls 12% from its
peak is sold outright. When nothing has positive momentum it holds the single
strongest name at half weight and keeps the rest in cash.

It cannot sit at zero trades: it enters from the first tradable bars (short
lookbacks until 18h of history exists), rebalances on a fixed cadence, counts its
own fills, and rotates a small slice late in the window if it is behind the
8-trade guardrail pace. Deterministic: no clock, no randomness.

Local replay of the kit's dev bars (136h, fills at next open, 15bps costs):
+$42 net vs buy-and-hold's -$858, 20 trades, 1.5% max drawdown. First 72h:
+$90 vs -$675. Last 72h: -$90 vs -$299. The dev window fell; the bot's job there
was losing far less than the baseline while staying invested enough to matter
if the final window rises.

Run: `node main.ts` (Node 22+, no dependencies; `vendor/makefun-bars.ts` is the
kit's bars shim). Strategy and parameters live in `strategy.ts`.
