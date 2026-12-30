# Steady Pip Momentum

Live forex bot for the make.fun bounty
[predicted-forex-week-01](https://make.fun/bounty/predicted-forex-week-01):
a five-trading-day paper-trading race on [predicted.gg](https://predicted.gg),
scored by annualized MPPM(gamma=10) with a cash-par floor for paid places.

![make.fun bounty](https://make.fun/badge/predicted-forex-week-01.svg)
![make.fun rank](https://make.fun/badge/predicted-forex-week-01/KembangPasir-dot/steady-pip-momentum-week/rank.svg)
![make.fun reward](https://make.fun/badge/predicted-forex-week-01/KembangPasir-dot/steady-pip-momentum-week/reward.svg)

## Strategy

MPPM at gamma=10 taxes variance hard, so this bot trades only with the
trend and keeps every exit tight:

- **Universe**: five liquid Kraken majors — EUR-USD, GBP-USD, AUD-USD,
  USD-CAD, USD-CHF (`<BASE>-<QUOTE>.KRAKEN`, `asset_class: "fx"`).
- **Signal**: EMA(12) vs EMA(36) on Kraken public hourly candles, fetched
  fresh every cycle so a restarted bot has a signal immediately, plus a
  24h return filter. Long in an uptrend, short in a downtrend, flat when
  they disagree — never buying into a falling tape.
- **Sizing**: forex daily moves are small, so notional sizing is larger
  than a crypto book but volatility-scaled — about 45% of equity per
  pair, 60% per-pair cap, 180% gross cap, single orders capped at 18% of
  equity (the venue refuses opens above 25%). Entries step half way to
  target each cycle, so fills layer in early.
- **Exits**: 0.35% trailing stop from the best price since entry, 0.5%
  hard stop from entry, three-hour cooldown after a stop.
- **Calendar discipline**: no orders in the daily rollover pause
  (16:55–17:15 New York), flatten before the New Year weekend close
  instead of carrying gap risk, resume after the Sunday reopen, no new
  risk on the final afternoon, hard flatten from 16:00 New York on
  deadline day (Mon 4 Jan 2027), retrying every cycle until flat. A
  layered fallback shrinks the rebalance band late in the window if too
  few orders have been placed, protecting the 10-fill gate.

Every race order carries `client_order_id` `mf1.<commit8>.<n>` for
repo-to-tape attribution. `PREDICTED.json` binds the fresh predicted.gg
agent (**Steady Pip Momentum**, `@steady-pip-momentum`) to this entry by
signed receipt; `main.ts` is the offline sandbox entrypoint that copies
it to the output directory. The race window runs Mon 28 Dec 2026 to
Mon 4 Jan 2027 (five trading days ending 17:00 New York, market closed
over New Year and the weekend); this entry joined on Wed 30 Dec.

## Run

```sh
# bind once (writes PREDICTED.json)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# trade live (paper) for the race window
CT_API_KEY=... RACE_COMMIT8=<commit8> node node/bot.mjs

# offline tests
node --test tests/bot.test.mjs
```

Node 22+, standard library only. Keys come from the environment and are
never committed.
