# Six-Hour Pump.fun Paper Trading Sprint

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/sanushi69/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/sanushi69/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A paper-trading bot for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05). It trades pump.fun memecoins on a replay of fresh chain data, ranked by net PnL, and only a bot that ends above holding cash qualifies for a reward.

## Strategy

Proven-riser pyramid: the bot waits for proof before it buys — a coin must have a real SOL reserve of at least 20 SOL with at least 100 lifetime trades, 20 distinct buyers and 20 SOL of lifetime buys. That admits only about 133 of the 1,223 coins in the dev window. It then buys a tiny first stake and adds each time the reserve doubles, only while the position is in profit (the 1%-of-reserve buy cap means a position is built gradually). It banks half the position the first time it doubles, then exits on a 20% real-reserve drawdown, a 1,500-slot stall without a new reserve high, a hard stop, or a time limit. It never re-enters a coin, keeps a cash reserve for transaction fees, and caps total exposure at 5 SOL so the 50% maximum-drawdown guardrail can never bind.

The design comes from the dev data, not from imitating the leaderboard: reactive momentum chasing loses here because prices jump 2.3x inside 2 slots at a breakout (a 2-slot latency means buying the top and selling the dump), and 27 of the 35 completers complete in their creation slot. The money is in the handful of late completers and 5x coins that climb over hundreds of slots — so the bot enters only proven climbers, pyramids into them, and lets the reserve decide the exit.

## Run it

The grader runs `node main.ts` (Node 22+). `strategy.ts` holds the strategy, `vendor/makefun-bot.ts` is the kit's SDK shim, copied byte for byte.

```sh
node main.ts
```

Backtest locally against the kit's dev window with the kit's engine port:

```sh
node tools/backtest.ts <path to the unpacked kit>
```

Dev-window result: **+0.73 SOL net PnL, 476 fills, 133 coins, 235 round trips, 32 wins, max drawdown 0.043** (10 SOL starting capital).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
