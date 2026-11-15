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

## Measured: one money module, daily-checkin (#6541)

Status: a measurement, not a decision. Every figure is marked measured, derived or assumed. The throwaway branch is `throwaway/6541-daily-checkin`, head `ebbe2979d8cd1c6baa4d157414d95bdc35198ded`, cut from `origin/main` at `42ecd3d99`. It was never pushed or merged.

### What was moved and what was not

- **Moved (measured):** the module's own collection, `daily_checkins`, behind `DailyCheckinPort` and `MongoDailyCheckinAdapter`. That is 5 model calls: the service's member read, the fence write and the check-in insert, and the member-data service's export read and erasure delete. The claim's transaction now runs on `TransactionPort.run`, and the port methods that write inside it take the token.
- **Not moved (measured):** 3 model calls stay as named exceptions in `scripts/lint-model-injection.mjs`. Two are the Point ledger (the key read and the Point insert), which `apps/api/src/point/**` owns and is founder-locked. The third is the member read that answers 401 for a deleted member (`@InjectModel(User.name)`), whose collection belongs to the user module.
- **The points write is not behind a port.** The service still calls the Point model itself, inside the claim's transaction, with the session taken from the token by `mongoSessionOf(tx)`. That is one more named exception, `mongoSessionOf(tx)` in `daily-checkin.service.ts`. The money write is therefore unchanged, query for query. The ads module is a different precedent: its Point calls run outside any transaction, so it had no session to hand over.
- **What it would take to move the points write (derived):** a Point ledger port with a method that takes the token, in `point/`, a locked folder (#6403). The daily-checkin side is 2 calls and 3 exceptions to delete. The port itself would be shared with every other writer of the ledger, so its cost belongs to #6403, not to this module. `PointService.addPointsToUser` is not session-aware (the service comment says so), so reusing it is not possible without editing the locked folder.

### Counts

| Figure                                            |                                   Value | Kind                          |
| ------------------------------------------------- | --------------------------------------: | ----------------------------- |
| Model calls in the folder, before and after       |                                 8 and 8 | measured (`audit:call-sites`) |
| Calls moved behind a port                         |                                       5 | measured                      |
| Calls left as named exceptions                    |                                       3 | measured                      |
| Calls passing a session, before                   |                 5 (3 check-in, 2 Point) | measured                      |
| Calls in the transaction that moved               |                 3 (read, fence, insert) | measured by reading the code  |
| Calls in the transaction that stayed              |            2 (Point read, Point insert) | measured                      |
| Transactions                                      |                                       1 | measured                      |
| Ports, port methods, models ported                |                                 1, 6, 1 | measured                      |
| Existing specs with a model stand-in that changed | 2 of 2 (service spec, member-data spec) | measured                      |
| Existing real-MongoDB specs changed               |                 0 of 2 (claim, indexes) | measured                      |

After the move the scan counts 3 calls passing a session instead of 5, though nothing changed in the transaction. The scan looks for an identifier named `session` or ending in `Session`, and `mongoSessionOf(tx)` is neither (measured). The transaction inventory also lost sight of the models in the claim: the site went from an opening site that names `checkinModel` to a wrapper caller with no model and `unresolved: true` (measured).

### Lines changed (measured, added plus deleted, `git diff --numstat origin/main`)

| Part                                                                  | Lines | Share |
| --------------------------------------------------------------------- | ----: | ----: |
| Service and module wiring (service, member-data service, two modules) |   193 |   17% |
| Existing tests changed (4 specs 23, shared real-MongoDB harness 8)    |    31 |    3% |
| Port and adapter                                                      |   206 |   18% |
| Contract suites (shared suite 346, real-MongoDB run 96)               |   442 |   38% |
| New money tests                                                       |   267 |   23% |
| Lint list and exceptions                                              |    20 |    2% |
| Total                                                                 | 1,159 |  100% |

Not in the total: the regenerated inventories. The scan rewrote 74 lines across `call-sites`, `stage-1-modules` and `tx-sites` (36 added, 38 deleted). They were restored, as the ticket asked, so the branch's audit specs fail on a stale list until they are regenerated.

### The money tests, and what each proved (real MongoDB, `npm run test:mongo -w gogocash-api`)

The spec `daily-checkin-money.mongo.spec.ts` was written first and run on main's service, where it passed (4 tests). It was then run against mutants of the service on main and of the ported code. A new test counts as red only if a mutant fails it.

| Test                                        | What it proves                                                                                                                                                                                                        | Red on mutant                                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Rollback after the check-in row was written | The check-in write is real, the error follows it, and no check-in, no Point row and no fence remain. The retry then grants once.                                                                                      | Check-in insert outside the session: 1 failed on main, 3 failed on the port. Point insert outside the session: failed. |
| Rollback after the Point row was written    | Same, with the error after the Point write.                                                                                                                                                                           | Point insert outside the session: failed on main and on the port.                                                      |
| Idempotency, three claims in a row          | One row, one Point, one analytics event, the same grant answered.                                                                                                                                                     | Schedule shifted by one day: failed.                                                                                   |
| Balance, a fixed sequence of claims         | For a seeded member (3 claimed days and an unrelated 100-point row) 9 claims over a cycle change, a gap and a concurrent pair leave the same grants, 7 daily rows, 150 points and a 250 balance as main, to the unit. | Schedule shifted by one day: failed.                                                                                   |
| Concurrency                                 | Covered by the existing `daily-checkin-claim.mongo.spec.ts` (200 parallel claims, one row, one Point). Not duplicated.                                                                                                | Point insert outside the session: that spec failed.                                                                    |
| The check-in half on the port               | A contract test: an error after the insert and the fence leaves neither, and two transactions that fence one row meet, retry and both commit.                                                                         | Fence or insert outside the session: failed.                                                                           |

The balance numbers were worked out by hand from the schedule (5, 10, 15, 20, 25, 35, 50) and then confirmed by running the spec on main's service. They are recorded in the spec as constants, so they do not depend on a second checkout. The existing failure-injection tests throw in place of a write, so none of them saw a real write followed by an error. That is the gap the two rollback tests close.

### Runs (measured)

- Baseline, before any change: `NODE_OPTIONS=--experimental-vm-modules npx jest src/daily-checkin --maxWorkers=50%` from `apps/api`: 8 suites passed, 2 skipped, 121 tests passed, 33 skipped. `npm run test:mongo -w gogocash-api -- src/daily-checkin/daily-checkin-claim.mongo.spec.ts src/daily-checkin/daily-checkin-indexes.mongo.spec.ts`: 2 suites, 33 tests passed.
- Final: the same command with the two new real-MongoDB specs added: 4 suites, 54 tests passed (33 existing, 4 money, 17 contract). The two existing specs have no diff. Unit specs of the folder, `src/audit` (with the inventories regenerated) and the account-deletion spec: 706 tests passed. `npm run typecheck -w gogocash-api` and `npm run lint:ci -w gogocash-api` passed, as did the 105 tests of the lint script.

### Friction

1. **A named result is not enough inside a transaction.** `insert` answers `'duplicate'` when the unique fence refuses a row, but MongoDB has already aborted the transaction. The service must throw out of the run at once. A second insert after the duplicate stayed pending past a 5 s test timeout (measured; the cause, a retry loop on an aborted transaction, is inferred). The port's comment says so.
2. **Two sources of the same store error.** The old code treated error 11000 as "a concurrent claim won". It still does for the Point insert, which is an exception, and now also for the check-in through a thrown `LostClaimError`. The service reads one store error code and one named result.
3. **The session reaches the Point write through the token**, with one `mongoSessionOf(tx)` in the service, called once and passed down. Each reference needs its own exception, so the count of calls decides the count of exceptions.
4. **No ticket exists for the user collection.** The `User` exception names #6541 because the lint wants a ticket.
5. **The inventories lose sight of the transaction** (see Counts). A session-passing call in an adapter reads as no session.
6. **A pinned example moved.** The transaction inventory spec used this claim as its example of "follows the session one step"; it now uses another site.
7. **Module wiring.** The data module (imported by the user and PDPA modules) now provides and exports the port, so its export-list spec changed. The alternative, a second provider in the claim module, would leave that spec alone.
8. **Specs kept their stand-ins** by wrapping the fake model in the real adapter, and `MongoTransactionAdapter` runs over the fake's `db`. No expectation changed.
9. **Nothing in the transaction port carries read or write concern**; the adapter takes the driver's defaults, as the code did. `withTransaction` semantics match `TransactionPort.run`: the whole function re-runs on a transient error, which the existing transient-error test and the new fence-conflict contract test both exercise.
10. **Prettier.** Running it over a `.mjs` script reformatted all of it. The lint script is not formatted by it.

### Time (an estimate, my own, not measured)

Reading the skill, the pattern page and the folder: about 40 minutes. Money tests on main and mutants: 20. Port, adapter and contract: 30. Service and wiring: 20. Spec and harness fixes: 15. Inventories, lint, mutants on the port, the probe: 30. About 2.5 hours of one agent's time.

### Rates, and their limits

Lines per moved call (derived, from the table above over 5 moved calls). The page's own rates are lines per call moved too, from three small non-money modules.

| Scope                                   |         Lines |  Per moved call | Page rate it is next to        |
| --------------------------------------- | ------------: | --------------: | ------------------------------ |
| Everything                              |         1,159 |           231.8 | 133.1 (with contract suites)   |
| Without the money tests                 |           892 |           178.4 | 133.1 (with contract suites)   |
| Without contract suites                 |           717 |           143.4 | 61.7 (without contract suites) |
| Without contract suites and money tests |           450 |            90.0 | 61.7 and 75.8 (sample)         |
| Per port method (6)                     | 1,159 and 717 | 193.2 and 119.5 | no page rate                   |
| Per model ported (1)                    | 1,159 and 717 |   1,159 and 717 | no page rate                   |

Against all 8 calls of the folder the same rows read 144.9, 111.5, 89.6 and 56.3 (derived). The #6540 plain-read measurement is not on main, so it is not in this table.

The page's 175 against 104 lines for a call with and without a session cannot be tested on this module: the 3 calls that move in the transaction are not separable from the 2 that do not in the diff. Reading the lines by hand, the transaction's share is the service rewrite (141 of 193 wiring lines), the token parameter on three port methods and the two contract tests of the fence and the rollback.

A money module costs more per call than the page's rates: 1.46 times the 61.7 without contract suites, and 1.74 times the 133.1 with them (derived). Most of the extra is not the transaction. The contract suite is 442 lines, 88 per moved call, against 71 per call for the three modules measured on the page (derived from 714 over 10). The new money tests are 267 lines, which no page rate includes. Without the money tests and with contract suites the ratio is 1.34.

Limits. This is the simplest money write in the product and is not on a locked path, so it is a floor, not an average (assumed from the ticket's choice, not measured). It is one module, one transaction and 5 moved calls. The points write was not moved, so the hardest part of the money layer, a port for the ledger that every writer shares, is not in these numbers. The money tests are new, so they cannot be compared with any other module. Rates over 5 calls move a lot with one call: a sixth moved call would lower every row by about 17 percent. The generated list carries the moving counts for every folder; this section holds none of them.
