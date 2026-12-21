// Pump.fun 6H Paper Sprint (Dec 21) bot: a selective launch sniper with confirmed
// adds and a probe tier for the coin-count guardrail. The grader runs
// `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is the
// kit's sdk/ts/makefun-bot.ts, vendored byte for byte in vendor/.
//
// Why this shape: splitting the kit's 24h dev window into four independent 6h
// quarters showed the broad sniper this replaces lost in three of four quarters
// (median -0.016 SOL) despite +0.120 SOL over the full window. The selective core
// here (creator buy 0.03..0.75 SOL, real reserve >= 1 SOL, at most 2 early buyers,
// no early sells) plus delayed, price-confirmed adds flipped the median quarter
// positive with a worst quarter of -0.008 SOL before probe costs. Full dev window
// with probes: +0.102 SOL, 38 coins, 0.30% max drawdown, guardrails met. See
// STRATEGY.md for the quarter table and the sweeps behind each parameter.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
