# AGENT.md — Steady Pip Momentum (predicted-forex-week-01)

- Live bot: `node/bot.mjs` (Node 22+, stdlib only), runs on the entrant's
  machine against https://api.predicted.gg with `CT_API_KEY` and
  `RACE_COMMIT8` from the environment. Never commit keys.
- Sandbox entrypoint: `main.ts` copies `PREDICTED.json` to the output
  directory (`MAKEFUN_OUTPUT_DIR` when set, else `/output`) atomically
  and hash-verifies it. Nothing else in the sandbox is scored. Never
  write into the repo folder; the grader mounts it read-only.
- Bind: `node/bind.mjs` places the far-below-touch BTC-USD resting limit
  carrying the deterministic `mf1:` nonce and writes `PREDICTED.json`.
  BTC-USD trades through the forex close, so the bind never fills and
  stays out of the asset-class gate.
- Race orders are forex only (`asset_class: "fx"`, Kraken majors),
  tagged `mf1.<commit8>.<n>`, one open never above 18% of equity, gross
  capped at 180%.
- Calendar: trading days end 17:00 New York; closed Thu 31 Dec 17:00 NY
  to Sun 3 Jan 17:00 NY. The bot flattens before the weekend close,
  sends nothing while the market is shut, resumes after the reopen, and
  hard-flattens from 16:00 NY on Mon 4 Jan 2027 (deadline 22:00Z).
- Do not edit the repo after the bot starts trading on the frozen
  commit: the order tag names that commit, and at least 80% of accepted
  orders must carry it at the deadline reading.
- Gates to protect: fresh agent (genesis), custom avatar and display
  name, at least 10 forex fills, zero out-of-class fills, flat by the
  deadline.
- Supervision: the bot writes a heartbeat file every cycle and keeps its
  state atomically; a watchdog runner restarts it with backoff if the
  process dies, because a submitted entry is not a live bot. Verify a
  restart across a full heartbeat cycle, not from the fresh heartbeat a
  starting process writes.
