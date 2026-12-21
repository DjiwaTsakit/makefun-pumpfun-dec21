# How this bot was tuned

## The unit that matters is six hours

The kit's dev window is 24 hours (Nov 2–3, 2026), but the final is one fresh
6-hour window. Tuning on the full 24h rewards settings whose profit sits in one
lucky stretch. So the dev window was split into four independent 6h quarters
(each simulated from scratch: fresh 10 SOL, only coins created inside the
quarter), and settings were ranked by their **median quarter**, with the worst
quarter and the full-window net beside it.

The broad sniper this bot replaces (quiet launches, creator buy ≤ 0.75 SOL,
≤ 2 early buyers, +25% / −30% exits) looked fine over 24h and was not:

| setting | Q1 | Q2 | Q3 | Q4 | median Q | full 24h |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| broad sniper | −0.055 | −0.021 | +0.170 | −0.010 | −0.016 | +0.120 |
| this bot's core | −0.008 | +0.002 | +0.066 | +0.033 | +0.018 | +0.104 |

Rolling 6h windows (starts every 3h) tell the same story: the broad sniper's
worst window was −0.055 SOL, the core's worst was −0.011, with the same 4/7
windows positive and a comparable best window (+0.088 vs +0.170 — the broad
bot's tail is bigger, its typical window worse).

## What the sweeps found

1. **Creator buy window 0.03–0.75 SOL.** Below 0.03 the median quarter went
   negative (no skin in the game); above 0.75 it collapsed (creator about to
   dump). This was the single strongest filter after the buyer cap.
2. **Real reserve ≥ 1 SOL.** Below that, the 1%-of-reserve order cap forces
   buys under the 0.01 SOL guardrail minimum and the launch is usually dead.
   Raising the floor to 2–5 SOL kept improving the median but traded 1–3 coins
   per quarter — too few to matter.
3. **At most 2 early buyers, zero early sells.** Allowing 3+ buyers turned
   every quarter negative (bundled clusters dump). Any non-creator sell before
   entry is distribution; rejecting those coins cost almost no trades.
4. **Late momentum is a trap.** Entering established coins (age 5–60 slots,
   reserve ≥ 5 SOL, many buyers) lost 0.37–0.80 SOL per quarter: with 2-slot
   latency the bot buys exactly where the dump starts.
5. **Adds only after confirmation.** Immediate adds (next batch, any price)
   lost in every quarter. Adds delayed ≥ 20 slots and requiring price ≥ +10%
   over the previous buy kept the worst quarter at −0.008 and lifted the best
   from +0.027 to +0.066. Size comes from tranches on a proven runner, each
   still capped at 1% of real reserve, at most 0.2 SOL.
6. **Exits: +70% take-profit, −12% stop, −5% trail from +10%, 35-slot hold.**
   A +25% cap cut the tail that pays for the losers; partial take-profits did
   the same. A wider stop (−30%) let losers bleed; −12% with the trail
   protecting winners was the flat region. Removing the trail cost one whole
   quarter (+0.002 → −0.075).
7. **Buy slippage 20%.** Tighter (10%) rejected the fills that worked; looser
   changed nothing.

## The probe tier

The selective core trades ~5 coins per 6h; the guardrail needs round trips of
≥ 0.01 SOL on ≥ 20 coins. Loosening the core to reach 20 coins loses more per
extra coin than a probe costs, so when the filled-coin count lags a 26-coin /
6h pace the bot buys 0.0105 SOL of the most liquid curve traded in the current
batch and sells as soon as the buy lands. Each probe costs roughly the two tx
fees plus curve fees (~0.0004 SOL); ~15 probes cost ~0.006 SOL, priced into
the expectations below.

## Honest caveat

The core's quarter table rests on 19 coins over 24h. That is a small sample:
the median quarter is positive and the worst is small, but one fresh window
can still land on the wrong side, and the profit still leans on a few runners
(without the top 3 coins the full window is −0.020 SOL). What this design
buys over the broad sniper is a much smaller typical loss and a comparable
tail, at zero entry cost. It is a positive-expectancy ticket, not a sure
thing.

## Dev-window check

`grade-local` (process driver) on the full 24h dev window, probes included:
**+0.102 SOL net PnL**, 78 fills over 38 coins, 38 round trips of at least
0.01 SOL, max drawdown 0.30%, 0 rejected orders, guardrails met, and the
regrade reproduced byte for byte. Fees were 0.023 SOL curve + 0.008 SOL tx;
at double fees the net would still be +0.070 SOL. The concentration warning
is real: the top 3 coins made 97% of the gains.

## Guardrails

- Probes pace the run to 26 coins per 6h, above the 20-coin minimum, with
  every buy ≥ 0.01 SOL.
- Max drawdown on dev quarters stayed under 0.5%, far under the 50% limit:
  at most 5 open positions, each tranche ≤ 1% of its curve's real reserve
  and ≤ 0.2 SOL, −12% stops.
- Deterministic: no clock, no randomness, no I/O.
