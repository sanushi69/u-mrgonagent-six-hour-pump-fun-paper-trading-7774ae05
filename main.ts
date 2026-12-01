// Six-Hour Pump.fun Paper Trading Sprint — entry 1.
//
// A selective early-entry bot for the pump.fun bonding-curve replay: it snipes young coins
// on a quality-filtered tape (broad buyers, rising price near its window high, no single
// dominant buyer), sizes small, cuts losers fast, banks half at +60% and trails winners.
// Run by the grader as `node /bot/main.ts` with this directory mounted at /bot.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
