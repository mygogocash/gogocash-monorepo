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

Calls that pass a session use a ratio: 175 / 104 = 1.68, the sample median with a session over without (S0.5, 7 and 11 sites). A call with a session costs the no-session rate times 1.68.

### The first rate is de-mixed (derived)

The 75.8 is a mean over a sample in which 7 of 18 sites pass a session (38.9 percent), so it already holds session cost. Multiplying session calls by the ratio again would count the uplift twice, about 20 percent too high. The generated table therefore uses a no-session rate for the first column: 75.75 / (1 + 7/18 x (1.68 - 1)) = 59.86 lines, and 59.86 x 1.68 for a call with a session. The other two rates were measured on three modules with no transaction, so they already are no-session rates and are used as they are. The page of the generated list shows the arithmetic and the unrounded figures.

Assumptions of the de-mixing: it treats medians as means; it assumes the whole of a site's cost scales with the session ratio, when a reviewer estimated that only the service-and-test part (about 62 percent of the 75.8) does, which makes the de-mixed figure a little low (the reviewer's second reading of the first column, on the counts of 15 Nov 2026, was about 470 to 480 Parts); and it rests on 7 session sites.

Only calls that are not yet behind a port are counted. A call in a file named `*.mongo.adapter.ts` is moved and gets no Parts; a file is recognised by its name. A folder on the lint list can still hold direct calls, and the generated table says so.

## Where the moving numbers are

This page holds no count that changes when a model call is added or removed. Every such number is in [stage-1-modules.md](stage-1-modules.md): the totals are in its "Totals" section, with the splits (locked or not, behind the layer or not) and the three Part totals; the per-folder table follows it. A test fails if this page copies the generated totals line.

## A correction to an earlier figure (dated)

On 15 Nov 2026, at the commit this table was first built, matching each file that holds a model call against the `founderLocked` globs of `scripts/risk-tier.config.json` gave 716 locked calls. S0.5 said 635 on the same day. S0.5 used a pattern that left out `admin/payout*`, `admin/rewards` and `admin/wallets`, which are `founderLocked` in the config. The two readings are fixed to that day. The generated list carries the current figure.

## What the columns are

Each column of the generated table is marked there as measured, derived or assumed. In short: calls, calls passing a session, models, files and locked are measured by the scan; behind the layer is read from the lint list; the Part counts are derived from the rates above, with 400 lines to a Part assumed. The ticket column is empty until Part 2.

## What this table cannot show

- The rates were measured on small, non-money code. The sample excluded locked paths, and the three real modules had no transaction.
- No locked-path call was ported. A locked folder's Part count has no money rate behind it.
- The first column rests on a de-mixed rate (see above): medians treated as means, the whole site cost scaled by the session ratio, 7 session sites. The generated figure may be a little low; the second reading, on the counts of 15 Nov 2026, was about 470 to 480 Parts.
- A per-call rate overstates a folder with many calls on one model, which pays for one port once. It understates a folder with many transactions, where the session ratio comes from 7 sites.
- A model is named by type or by receiver name, so one model under two names counts twice.
- The Postgres side is not in these numbers.
