# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/careei/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/careei/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar ranks 183 pre-token protocols by implied value: what each protocol's token would be worth if its record stayed as it is. The value follows only from the snapshot's own figures — TVL with a sub-linear multiple, seven-day growth, age with no token, and chain breadth — and every row carries a concrete farm plan with costs and times. The dashboard is a static page with a sortable, filterable board, a detail view per protocol, a live-token view set aside from the ranking, and a model sandbox that re-ranks the board live.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json
```

## Check the model

The board never tests the model against a market price, so `lib/backtest.ts` scores the
24 live-token protocols with the same model and compares the implied value with the market cap:

```sh
MAKEFUN_OUTPUT_DIR=out node lib/backtest.ts --input snapshot.json
```

It writes `out/backtest.json` (median ratio, hit rates, rank correlation, slices by TVL and growth)
and prints a summary. The run is deterministic.

---

Entered on [make.fun](https://make.fun/?ref=k331nctw&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
