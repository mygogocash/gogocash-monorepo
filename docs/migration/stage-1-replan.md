# Stage 1 re-plan on the measured size of the layer (#6529)

Status: a working page for a founder decision. Nothing here is decided. This is Part 1 of 2: the measured rates, the per-folder table and its limits. The options and the date ranges are Part 2.

The per-folder table is generated, not written here. It is in [stage-1-modules.md](stage-1-modules.md) (data in `stage-1-modules.json`) and is rewritten by `npm run audit:call-sites -w gogocash-api`. A test compares it with a fresh scan, and a second test checks that the totals line below is the one in that page.

## The three rates

All three are from S0.5 of [stage-0-evidence.md](stage-0-evidence.md) and are copied, not re-derived. A rate is lines changed per model call moved behind a port.

| Rate                                        | Lines per call | Source and arithmetic                                                            | Includes                                                                                                                                      | Does not include                                  |
| ------------------------------------------- | -------------: | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Sample, one port per (module, model)        |           75.8 | 204,078 / 2,694. Estimate "B, per (module, model)" in S0.5, from 24 ported sites | Service and test edits at the sample median, a port and adapter per (module, model) unit, aggregation and raw driver calls at the sample rate | A contract suite, any locked path, any money code |
| Three real modules, without contract suites |           61.7 | 617 / 10. `countries`, `app-chrome` and `home-layout` (#6511)                    | Service and wiring, existing tests, port and adapter                                                                                          | Contract suites, a transaction, money             |
| Three real modules, with contract suites    |          133.1 | 1,331 / 10. Same modules                                                         | The above plus the contract suites (714 of the 1,331 lines)                                                                                   | A transaction, money, larger modules              |

Calls that pass a session use a ratio: 175 / 104 = 1.68, the sample median with a session over without (S0.5, 7 and 11 sites).

## Totals at the last regeneration

Totals: 2693 model calls in 100 folders, 464 passing a session, 716 in locked files, 39 in folders already behind the layer; Parts of 400 lines at the three rates: 570.0, 464.3, 1001.5.

Locked calls are decided per file against the `founderLocked` globs of `scripts/risk-tier.config.json`. S0.5 gives 635 of 2,694. The 81 extra calls are in three globs that S0.5's list did not hold: `admin/payout*` (16 calls), `admin/rewards` (41) and `admin/wallets` (24). Main also has one call fewer than at S0.5. Both are checked: S0.5's own regex gives 635 on today's tree.

## What the columns are

Each column of the generated table is marked there as measured, derived or assumed. In short: calls, calls passing a session, models, files and locked are measured by the scan; behind the layer is read from the lint list; the Part counts are derived from the rates above, with 400 lines to a Part assumed. The ticket column is empty until Part 2.

## What this table cannot show

- The rates were measured on small, non-money code. The sample excluded locked paths, and the three real modules had no transaction.
- No locked-path call was ported. A locked folder's Part count has no money rate behind it.
- A per-call rate overstates a folder with many calls on one model, which pays for one port once. It understates a folder with many transactions, where the session ratio comes from 7 sites.
- A model is named by type or by receiver name, so one model under two names counts twice.
- The Postgres side is not in these numbers.
