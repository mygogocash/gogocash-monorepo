# Stage 1 re-plan on the measured size of the layer (#6529)

Status: a working page for a founder decision. Nothing here is decided. This is Part 1 and Part 2 of the page: the measured rates, the per-folder table and its limits, and, in the last section, the options for the founder. No date is given, and the last section says why.

The per-folder table is generated, not written here. It is in [stage-1-modules.md](stage-1-modules.md) (its per-folder rows are in `stage-1-modules.rows.jsonl`, its totals in `stage-1-modules.totals.json`). Every Part regenerates the shard files under `docs/migration/call-sites/`, and a test rebuilds the module rows from the scan's sites (calls, session, moved by the adapter file name, locked by the founder-locked globs, the file set and the model map) and checks that sum against the shards, field by field. The page, the totals and the rows file are rewritten only by `npm run audit:call-sites -w gogocash-api -- --totals`, by whoever ends a merge batch, so they may be behind the shards. A test checks that the totals line below is not copied from that page.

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

## Measured: one plain-read folder, admin/search (#6540)

Status: measured on 15 Nov 2026, and only partly: **one folder of the three was finished.** The two others were not started. The other candidates were judged by reading and search, not by trying; each has an obstacle (reasons below) that adds a port-design decision, such as a hydrated document or a plain row, or a duplicate-key result. That decision has to be made once for the project. It does not stop a move. Marks used in this section: **M** measured by a command, **D** derived from measured numbers, **A** assumed.

The work is on a throwaway branch that is not pushed and never merged: `throwaway/6540-plain-reads`, head `bbb59742c3fad93be24e40fcebf90c2007e4704e`, one commit, `throwaway: admin/search`, on top of `origin/main` at the time. Recompute with `git show --numstat bbb59742c`.

### How the folders were chosen

Filter on `stage-1-modules.rows.jsonl` (M): no call passing a session, 20 to 60 calls, no moved call yet, no call in a file that matches a founder-locked glob. A short list of folders passes (the generated list holds the counts). They were judged by reading and by `grep` for hydrated `.save()`, duplicate-key reads (code 11000), raw `.collection` access, aggregations and the specs that use `getModelToken`. They were not each tried. The judgement is **D**.

| Folder                                         | Why taken or rejected                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin/search`                                 | **Taken.** One service file, three models the folder owns (rules, featured terms, blacklist), no `.save()`, no raw driver, no money. Offer is owned by the offer module and stays as a named exception. It holds no aggregation.                                                            |
| `sponsor`                                      | Rejected. Ten `.save()` calls on hydrated documents, four services sharing six models, and sponsor invoices (a money path in the sense of D5).                                                                                                                                              |
| `partner`                                      | Rejected. Two `.save()` calls, five duplicate-key reads, `QuestOutbox` owned elsewhere, models injected as `null`, and a daily point cap (a money Part, D5).                                                                                                                                |
| `notification`                                 | Rejected for this ticket. Lease and retry rows (`findOneAndUpdate` with `sort`), a raw `model.collection` index check (`notification-skip-counter.service.ts`, line 234 on `origin/main`), `maxTimeMS`, fire-and-forget writes, five duplicate-key reads, seven specs with `getModelToken`. |
| `notification-campaign`                        | Rejected. Same traits as `notification`; its aggregates run on ledgers that `notification` owns.                                                                                                                                                                                            |
| `customer-billing`                             | Rejected. A billing ledger and webhook inbox with duplicate-key reads: a money Part.                                                                                                                                                                                                        |
| `admin/credit-scores`                          | Rejected. It holds the aggregations (three), but they run on `User` and `Conversion`, which other modules own. Only a minority of its calls are on models it owns.                                                                                                                          |
| `admin/dashboard`                              | Rejected. Eleven aggregations, all on models other modules own (none of its models is its own).                                                                                                                                                                                             |
| `admin/transactions`, `admin/money-operations` | Rejected. Reads of `Conversion` and `Withdraw` (money tables); `money-operations` also uses a raw collection and a duplicate-key code.                                                                                                                                                      |
| `pdpa`                                         | Rejected. most of its models are owned elsewhere.                                                                                                                                                                                                                                           |

So the aggregation condition was not met: in this band no aggregation runs on a model the folder owns. That is a finding, not a gap in effort (**D**).

### The numbers for `admin/search`

| Item                                                                          |                                                                                                    Value | Mark                                                                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------: | ------------------------------------------------------------------------------------------- |
| Model calls in the folder before (dated 15 Nov 2026, at the throwaway's base) |                                                                                                       28 | M (scan)                                                                                    |
| Calls on models the folder owns, in the service before                        |                                                                                                       24 | M (by hand: 12 rules, 7 terms, 5 blacklist)                                                 |
| Owned calls moved, as port methods                                            | 24 owned calls, as 19 port methods (5 + 6 + 8); the scan's "moved" count went from 0 to 19 adapter calls | M (`npm run audit:call-sites`, then the generated files restored)                           |
| Calls left, on a model owned elsewhere (`Offer`), as one named exception      |                                                                                                        4 | M                                                                                           |
| Port methods                                                                  |                                                                                                       19 | M                                                                                           |
| Models moved / models left as an exception                                    |                                                                                                    3 / 1 | M                                                                                           |
| Lines changed: service and module wiring                                      |                                                                              161 (service 155, module 6) | M (`git show --numstat`)                                                                    |
| Lines changed: existing tests                                                 |                                                                                                        9 | M                                                                                           |
| Lines changed: ports and adapters                                             |                                                                                                      421 | M                                                                                           |
| Lines changed: contract suites                                                |                                                       677 (shared contracts 428, real-MongoDB specs 249) | M                                                                                           |
| Lines changed: anything else (lint list and its one exception)                |                                                                                                        8 | M                                                                                           |
| Total                                                                         |                                                                                                    1,276 | M                                                                                           |
| Existing specs of the folder                                                  |                             pass, with only the stand-ins wrapped in the adapter; no expectation changed | M                                                                                           |
| Time                                                                          |         about 10 minutes by the shell clock from the start of the ticket to the commit, reading included | M for the clock, but short because most of it was typing; a human builder will not match it |

Not in these lines: the regenerated inventories (call sites, MongoDB feature inventory), the recorded-response specs of Part 2, the throwing-stub run, mutants, and a fake store with its contract run. The merged Parts did these, so the real cost of a Part is higher than the number here (**A**: the generated files are the same size for any folder; the other four steps were not measured).

### The rates

Without contract suites means every file except `*.port.contract*`. Lines for `admin/search` include the module wiring (6 lines in `admin.module.ts`) and the lint list (8 lines), which sit outside its folder. The merged modules' per-module lines are **D** (from `git show --numstat 0973129b1`, the three module folders only). The folders sum to 603 and 1,317. The page's top rates (61.7 and 133.1) use 617 and 1,331, which also hold 14 lines outside the folders: `product-access` 3, 3 and 3, one script 3, one e2e spec 2 (verified in that commit). Those 14 lines are real cost of the move. Neither figure holds the shared lint script and its tests, nor the shared test-support file.

**Calls, two bases.** At `0973129b1^` the three merged modules held 10 model calls in their services (5, 3 and 2: `countries` had one call on a region model that stayed as a named exception). 9 moved (4, 3 and 2), which equals their port methods (4, 3 and 2; counted in the port files, where `grep "abstract "` also counts the class line). The page's top rates divide by 10, the calls that existed. This section divides by the calls that moved.

Dated note, 15 Nov 2026: on the moved-call base the merged rates are about 67.0 (603 / 9) and 146.3 (1,317 / 9), or 68.6 and 147.9 with the 14 outside lines. The generated table's rates are on the existing-call base (61.7 and 133.1). The three rates at the top of the page and the generated list are unchanged.

`admin/search`: 28 calls existed, 24 on its own models (12 rules, 7 terms, 5 blacklist) and 4 on `Offer`. The 24 moved, as 19 port methods (5 + 6 + 8), over 3 models.

| Unit (`admin/search`, **D**) | without contract suites | with contract suites | Merged modules, without (each of the three, then pooled) | with                              |
| ---------------------------- | ----------------------: | -------------------: | -------------------------------------------------------- | --------------------------------- |
| Per call moved (24)          |         25.0 (599 / 24) |    53.2 (1,276 / 24) | 54.3, 81.0, 71.5; pooled 67.0                            | 108.0, 183.3, 167.5; pooled 146.3 |
| Per port method (19)         |         31.5 (599 / 19) |    67.2 (1,276 / 19) | 54.3, 81.0, 71.5 (equal to per call); pooled 67.0        | same as per call; pooled 146.3    |
| Per model (3)                |                   199.7 |                425.3 | 217, 243, 143; pooled 201                                | 432, 550, 335; pooled 439         |
| Per call that existed (28)   |                    21.4 |                 45.6 | pooled 60.3 (603 / 10)                                   | pooled 131.7                      |

On those rates `admin/search` costs about 63 percent less per call than the pooled merged rate (25.0 against 67.0; 53.2 against 146.3), and about 53 percent less per port method (31.5 against 67.0; 67.2 against 146.3). It is about the same per model (199.7 against 201; 425.3 against 439).

**Is a plain-read folder cheaper per call?** On this one folder, yes: well under half of the merged per-call rate. The reason found is that a port, an adapter and a contract harness are paid once for each model, and `admin/search` puts about 6 port methods on each of its models, against 2 to 4 on each merged module. That is an explanation that fits four points, not a tested one. The page already warned that a per-call rate overstates a folder with many calls on few models; this is the first measurement of it. The comparison of units over all five data points is at the end of the two measured sections.

### The recipe (for a plain call)

1. List the folder's calls by model (the scan's per-model rows). A model another module owns is ported here too, in this module's own adapter, with its calls unchanged (founder decision, 18 Nov 2026, #6402 question 2, option A; the rule is in [data-access-pattern.md](../../knowledge/practice/data-access-pattern.md)).
2. For each model the folder calls, including one another module owns (step 1), write `<m>.port.ts`: an abstract class, plain row types, and one method per distinct call (merge calls with the same filter, sort and options). Write what each method promises in a doc comment: order, missing row, duplicate.
3. Write `<m>.mongo.adapter.ts`: the constructor takes the model; each method sends exactly the old call, with the same chain (`.lean()`, `.select`, `.sort`, `.exec()` or none). Export the provider constant.
4. Write the contract (`describe<M>PortContract`) and the real-MongoDB spec from the template: collection name, indexes, a failing view for the broken port.
5. Run the contract on real MongoDB and fix the contract where the server disagrees (see below). Do not change an adapter query to make a contract pass.
6. In the service, inject the ports instead of the models, replace each call, and drop the `toObject()` calls the port now does.
7. Add the providers to the module that provides the service. Keep the model's `forFeature` entry, since the adapter needs it.
8. In the existing spec, wrap each model stand-in in the real adapter (`new Mongo<M>Adapter(model as never)`). Change no expectation.
9. Add the folder to `MODULES_BEHIND_THE_LAYER`. A model another module owns needs no named exception: its calls are in this module's adapter (step 1).
10. Run the folder's specs, the contract on real MongoDB, `typecheck`, `lint:ci`, then regenerate the inventories and run the recorded-response and mutant steps of [data-access-pattern](../../knowledge/practice/data-access-pattern.md).

### What was and was not mechanical

Of the 24 owned calls (**M**, counted by hand from the old service):

| Kind of call                                          | Count | Could a codemod do it?                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `findById(...)` with `lean`, with or without `select` |     6 | Yes. Same text, one port method per distinct chain.                                                                                                                                                                                                        |
| `find(filter)` with `sort` and `lean`                 |     5 | Yes, if the filter is a literal. A filter built from a variable needs a person to name the method.                                                                                                                                                         |
| `findByIdAndDelete(...)`                              |     4 | Yes.                                                                                                                                                                                                                                                       |
| `create(...)`                                         |     4 | Partly. The call is easy; the decision is what the port returns (the old code returned a hydrated document and then called `toObject()`, and an existing spec stubbed `create` with an object that has no `toObject`). A rule per project would settle it. |
| `findByIdAndUpdate(..., { returnDocument: 'after' })` |     3 | Partly, for the same reason.                                                                                                                                                                                                                               |
| `bulkWrite(...)`                                      |     2 | No. The result shape had to be chosen, and the real server contradicted the first contract (below).                                                                                                                                                        |

So at most 15 of 24 calls (63 percent) are mechanical (an upper estimate: some `find` filters in other folders are built from variables, and then need a person), 7 (29 percent) need one project-wide rule, and 2 (8 percent) need thought (**D**). The other steps: the three real-MongoDB specs (249 lines) were written from one template with four parameters, so they could be generated. The shared contracts (428 lines, 34 percent of the total) test behaviour and need a person. The service edit (155 lines for 24 calls) is mostly receiver renames and dropped chains; a TypeScript-compiler codemod could do the plain calls and leave a marker on the others.

What a codemod would take (not written): a script on the TypeScript compiler API that finds `this.<name>Model.<method>(...)` on an injected model, classes the call by method and chain, emits one port method per class with argument types taken from the checker, rewrites the call, and adds the provider. It cannot write the port's promises or the contract. A guess is a few hundred lines of script plus fixtures (**A**), and it would pay only if many folders look like this one, which the table above says they do not.

Friction worth recording:

- The contract's first version said an import leaves a listed blacklist term untouched and counts it as 0 modified. Real MongoDB answered 1: the likely cause is that Mongoose adds `updatedAt` to each `bulkWrite` update, so a matched term is modified (this cause was not isolated; the 1 is what the server returned). The contract and the port comment now say so. A fake store would have hidden this.
- Prettier rewrote 200 lines of `scripts/lint-model-injection.mjs` when it was run over the folder; the file is not Prettier-formatted. Run Prettier on explicit paths only.
- A duplicate blacklist term makes the store throw. The old code let it escape; the contract pins that, as the pattern asks for a decision.
- The module that provides `SearchService` is the large `AdminModule`; no new module was needed.

### Checks run on the throwaway head (M)

- Folder specs (`NODE_OPTIONS=--experimental-vm-modules npx jest src/admin/search --maxWorkers=100%`): 49 passed; the three real-MongoDB specs skip without a server.
- Contract suites on real MongoDB (`npm run test:mongo -w gogocash-api -- <the three specs>`): 3 suites, 28 tests, all passed. The runner started its own throwaway single-node replica set on loopback and removed it. It used the cached `mongod` 8.3.7 of another checkout through `MONGO_TEST_CACHE_DIR`, so nothing was downloaded.
- `npm run typecheck -w gogocash-api`: passed. `npm run lint:ci -w gogocash-api`: passed.
- Not run on the throwaway: `src/audit` (the generated inventories were deliberately restored, so a fresh scan would differ), recorded responses, mutants, `knip`.

### What this adds to the reading of the generated table

- In the band the list's filter selects, one folder qualified as plain. The others were held by hydrated saves, duplicate-key reads, leases, raw driver access, money paths or models owned elsewhere. The table cannot show these traits, so "no session" is not enough to call a folder plain.
- Nothing in the generated list, the three rates or the Part 2 options changed.
- To finish this measurement, a second and a third plain folder are needed, found by the traits above and not by the session column. An aggregation on a model the folder owns was not found in this band.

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

The adapter also holds `createCollection` and `createIndexes` in `ensureStorage`; the scan does not count them as model calls, so they are in none of the call counts here.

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

The balance numbers were worked out by hand and are equal to what main gives: 20 + 25 + 35 + 50 + 5 + 5 + 10 = 150 daily points on the schedule 5, 10, 15, 20, 25, 35, 50, plus a 100-point seed, 250. They are recorded in the spec as constants, so they do not depend on a second checkout. The existing failure-injection tests throw in place of a write, so none of them saw a real write followed by an error. That is the gap the two rollback tests close.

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

Lines per moved call (derived: lines from the table above over 5 moved calls). 8 model calls existed in the folder; 3 stay as named exceptions. Each figure is labelled with exactly what it includes.

| What the lines include                               | Lines | Per moved call (5) | Per call that existed (8) | Per port method (6) | Per model (1) |
| ---------------------------------------------------- | ----: | -----------------: | ------------------------: | ------------------: | ------------: |
| Without contract suites, without the new money tests |   450 |               90.0 |                      56.3 |                75.0 |           450 |
| With contract suites, without the new money tests    |   892 |              178.4 |                     111.5 |               148.7 |           892 |
| Without contract suites, with the new money tests    |   717 |              143.4 |                      89.6 |               119.5 |           717 |
| Everything (contract suites and money tests)         | 1,159 |              231.8 |                     144.9 |               193.2 |         1,159 |
| The new money tests alone                            |   267 |               53.4 |                      33.4 |                44.5 |           267 |

**Like for like with the page's rates.** The page's rates have no money tests. Without contract suites and without money tests, 90.0 against 61.7 is 1.46 times. With contract suites and without money tests, 178.4 against 133.1 is 1.34 times. These two page rates divide by the calls that existed (10), while 90.0 and 178.4 divide by the calls that moved (5). On the moved-call base of the merged modules (67.0 and 146.3, see the #6540 section) the ratios are 1.34 and 1.22. The money tests are a separate cost of about 53 lines per moved call, and are not part of any ratio to a page rate.

The contract suite is 442 lines, 88 per moved call, against 71 per call that existed (714 over 10) for the three modules measured on the page, or 79 per moved call (714 over 9) (derived). Most of the difference from the page's rates is therefore not the transaction.

The page's 175 against 104 lines for a call with and without a session cannot be tested on this module: the 3 calls that move in the transaction are not separable from the 2 that do not in the diff. Reading the lines by hand, the transaction's share is the service rewrite (141 of 193 wiring lines), the token parameter on three port methods and the two contract tests of the fence and the rollback.

Limits. This is the simplest money write in the product and is not on a locked path (assumed from the ticket's choice, not measured). It is one module, one transaction and 5 moved calls, so a sixth moved call would lower every per-call row by about 17 percent. The points write was not moved, so the hardest part of the money layer, a port for the ledger that every writer shares, is not in these numbers. The money tests are new, so they cannot be compared with any other module. The generated list carries the moving counts for every folder; this section holds none of them.

## Reading the two measurements together (#6540, #6541)

Five data points, all **D** (derived from the commits named above), per call moved, per port method and per model. Lines for `daily-checkin` are without the new money tests in the first block; its money tests are added in the second.

| Point                                | Calls existed | Calls moved | Port methods | Models | Lines without contract suites |  with | Per call (without / with) | Per port method (without / with) | Per model (without / with) |
| ------------------------------------ | ------------: | ----------: | -----------: | -----: | ----------------------------: | ----: | ------------------------- | -------------------------------- | -------------------------- |
| `countries`                          |             5 |           4 |            4 |      1 |                           217 |   432 | 54.3 / 108.0              | 54.3 / 108.0                     | 217 / 432                  |
| `app-chrome`                         |             3 |           3 |            3 |      1 |                           243 |   550 | 81.0 / 183.3              | 81.0 / 183.3                     | 243 / 550                  |
| `home-layout`                        |             2 |           2 |            2 |      1 |                           143 |   335 | 71.5 / 167.5              | 71.5 / 167.5                     | 143 / 335                  |
| `admin/search`                       |            28 |          24 |           19 |      3 |                           599 | 1,276 | 25.0 / 53.2               | 31.5 / 67.2                      | 199.7 / 425.3              |
| `daily-checkin`, without money tests |             8 |           5 |            6 |      1 |                           450 |   892 | 90.0 / 178.4              | 75.0 / 148.7                     | 450 / 892                  |
| `daily-checkin`, with money tests    |             8 |           5 |            6 |      1 |                           717 | 1,159 | 143.4 / 231.8             | 119.5 / 193.2                    | 717 / 1,159                |

**Spread (largest over smallest), without and with contract suites.**

| Unit            | Four points (the three merged and `admin/search`) | Five points (adding `daily-checkin` without money tests) |
| --------------- | ------------------------------------------------- | -------------------------------------------------------- |
| Per call        | 3.2 / 3.4                                         | 3.6 / 3.4                                                |
| Per port method | 2.6 / 2.7                                         | 2.6 / 2.7                                                |
| Per model       | 1.7 / 1.6                                         | 3.1 / 2.7                                                |

**Cost tracks models: weak evidence only.** On the four points per model is the tightest unit, but all three merged modules have exactly one model, so "per model" cannot be told apart from "per module" on them, and models per folder and port methods per model are confounded in `admin/search`. `daily-checkin` has one model and costs 450 and 892 lines per model without its money tests (717 and 1,159 with them), far outside the per-model band of the others (143 to 243, and 335 to 550). That weakens the claim further. No implication is drawn for the whole layer from it.

**The range per call.** Across the five points, lines per call moved run from 25 (a plain folder with many calls on few models) to 90 (a money module, without its money tests) without contract suites, and from 53 (the same plain folder) to 183 (`app-chrome`, a small merged module) with them. The two ends with contract suites are not the money module: at 178 it sits just below the dearest plain module. The generated table's single rate is neither a floor nor a ceiling for a folder. On these five points the cost per call falls as more calls share a model and a port method, and rises when a contract suite or money tests are added; with five points that is a description of them, not a rule for the rest.

**An uncertainty the re-plan has to resolve (arithmetic, not a forecast).** The per-call and per-model readings of a folder differ by its calls per model divided by the calls per model of the merged modules (about 3, pooled). A folder with 12 or more calls on one model is priced about four times higher by a per-call rate than by a per-model rate. For `admin/search`, 24 calls on 3 models, the factor is about 2.7 (24 x 67.0 over 3 x 201).

## Measured: two folders with writes, partner and notification (#6557)

Dated 16 Nov 2026. Two more folders were moved on throwaway local branches that were never pushed, with the rules settled on #6557 as recipe steps (plain rows and intent writes; a named result for a duplicate key outside a transaction; row claims and raw collection access). The method and units are those of the `admin/search` measurement above: hand-written lines added plus deleted from `git diff --numstat`, generated files apart, contract suites as their own bucket, divided by calls moved. A second agent recounted each measurement from its commits. The throwaway heads were `14a6c34a9` (`partner`, cut from main `af0bcce82`) and `198ffe736` (`notification`, cut from main `8714359aa`). The full tables are in the comments of 16 Nov on #6557.

Line and call counts are **M** (counted from those commits with `git diff --numstat` and by reading the call sites); the per-call rates are **D** (lines divided by calls moved).

| Point                                  | Calls in the folder | Calls moved | Port methods | Lines without contract suites |  with | Per call (without / with) |
| -------------------------------------- | ------------------: | ----------: | -----------: | ----------------------------: | ----: | ------------------------- |
| `admin/search` (#6540, for comparison) |                  28 |          24 |           19 |                           599 | 1,276 | 25.0 / 53.2               |
| `partner`                              |                  29 |          22 |           19 |                         1,096 | 2,350 | 49.8 / 106.8              |
| `notification`                         |                  46 |          40 |           31 |                         1,916 | 3,666 | 47.9 / 91.7               |

**What the two add.** A folder with writes, saves, duplicate-key reads or row claims costs about twice `admin/search` per call moved: 1.9 to 2.0 times without contract suites, 1.7 to 2.0 times with. `admin/search` is the only plain-read folder measured, and it is the cheapest point on this page: the three merged modules cost 54 to 81 lines per call without contract suites, so against them the two new folders are no dearer. The two new folders agree with each other: 49.8 against 47.9 without contract suites (4 percent apart), and 106.8 against 91.7 with (about 15 percent apart).

**What each rule turned into a recipe step.**

| Rule                                                                                                   | `partner`                                                                                                                                                                                                                                                                 | `notification`                                                      |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Plain recipe                                                                                           | 19 of 19 calls moved                                                                                                                                                                                                                                                      | 26 of 26                                                            |
| A load-change-save (rule 1): the load is one of the folder's calls, the `.save()` is outside the count | 1 of 2 loads moved: the credential revoke, whose old save and new method send the same update (recorded from the driver). The registry load and its save are blocked: the save carries a version guard only when an array changed, so moving it needs a fix-first change. | none in the folder                                                  |
| A duplicate-key read outside a transaction (rule 2)                                                    | 2 of 2                                                                                                                                                                                                                                                                    | 7 of 7                                                              |
| A row claim (rule 3)                                                                                   | none                                                                                                                                                                                                                                                                      | 7 of 7, with the same queries                                       |
| `createIndexes()` at run time and a raw index-readiness read (rule 3)                                  | none                                                                                                                                                                                                                                                                      | 3 of 3 (not in the scan's 46)                                       |
| Operator index migration scripts (rule 3)                                                              | none                                                                                                                                                                                                                                                                      | 3 files, 583 lines, left as scripts                                 |
| A model owned by another module                                                                        | 6 calls blocked (`QuestOutbox`)                                                                                                                                                                                                                                           | 6 calls blocked (`User`), 7 with one helper the scan does not count |

**The main blocker is the same in both: a model another module owns.** Neither folder can be put on the lint's list of modules behind the layer until that model has a port, or the call is a named exception: `partner` would need 6 named exceptions today and `notification` 5. The rules of #6557 removed the earlier blockers (duplicate keys, claims, raw access, and saves that carry no guard); the one save left is blocked by a guard that must be fixed first. The foreign model is about the order in which modules move, not about a rule. Since 18 Nov 2026 it no longer blocks either folder: the founder decided (#6402, question 2, option A) that a module ports the models it reads or writes in its own adapter, even when another module owns them.

**Limits, so the figures are not over-read.**

- `partner`: a 180-line spec that records the commands of the two saves is outside the 2,350. With it the rates are 58.0 and 115.0. The 22 calls are 19 plain, 2 duplicate-key reads and the revoke's load; the 7 not moved are the 6 on `QuestOutbox` and the registry load. The revoke's `.save()` itself is in the lines and not in the 22; counted as a 23rd operation the rates are 47.7 and 102.2.
- `notification`: one existing spec changed. It asserts a module's exact provider list, and the move adds a provider. Read strictly (a call whose move changes an expectation is blocked) the figures are 39 calls, about 3,335 lines, and about 45.5 and 85.5 per call. The shared row-claim contract named by the pattern page did not exist yet, so a 135-line stand-in is in the contract bucket; left out, the rate with contract suites is 88.3.
- Time is not given. An agent did each move in minutes, which says nothing about an engineer's time. The rates are in lines, as everywhere on this page.
- Two folders. Neither has a transaction or a money write, so these figures say nothing about the money rate, which is measured above (`daily-checkin`) and on #6558 (the Point port).

## Measured: one module end to end on Postgres, app-chrome (#6589)

Dated 16 Nov 2026. Asked for by the founder's re-plan decision of 16 Nov ("re-plan: A", #6529): before buying the rest of the layer, what does one module cost on Postgres? `app-chrome` was chosen because it is fully behind the layer with no named exception. Its MongoDB side is the `app-chrome` row of the table above.

The work is three stacked Draft pull requests, not merged when this was written: #6591 (the Postgres adapter, a migration, a test helper), #6593 (parity with MongoDB), #6596 (the same tests made safe to run on a hosted server, at commit `fd1ccd803`). All three were cut from main `ddcc57824`. Lines are hand-written lines added plus deleted from `git diff --numstat`, the lockfile apart (**M**); splits and ratios are **D**; "paid once" against "paid per module" is a judgement (**J**). A second agent recounted every figure from the commits.

**Nothing in the running API changed.** No service, controller or module file is in any of the three diffs. The Postgres adapter is constructed only by tests.

### What it cost

| Bucket                                                                                          |     Lines | Paid                                                                        |
| ----------------------------------------------------------------------------------------------- | --------: | --------------------------------------------------------------------------- |
| Library declarations (`pg`, `kysely`)                                                           |         6 | once                                                                        |
| Test helper for a throwaway or hosted PostgreSQL, with its redaction, and the helper's own spec |     1,818 | once, for the test side                                                     |
| Server-facts probe                                                                              |       220 | once                                                                        |
| Runbook                                                                                         |       181 | once                                                                        |
| Migration and the function that applies it                                                      |        54 | per module                                                                  |
| The adapter                                                                                     |       142 | per module                                                                  |
| The shared contract run on Postgres                                                             |       140 | per module                                                                  |
| Parity with MongoDB, and the recorded responses replayed on Postgres                            |     1,035 | per module, though about 210 of these lines are generic and would be shared |
| **Whole slice**                                                                                 | **3,596** |                                                                             |

Paid once: 2,225 as bucketed, or about 2,435 if the generic part of the parity test is moved there. Per module: 1,371, or about 1,161.

### Next to the MongoDB side of the same module

|                              | Without test suites | With the contract run | With parity and recorded checks |
| ---------------------------- | ------------------: | --------------------: | ------------------------------: |
| MongoDB side (the row above) |                 243 |                   550 |            not done for MongoDB |
| Postgres side                |                 196 |                   336 |                           1,371 |

This is not like for like, and the fair reading is this: for the same three-method module, the Postgres adapter cost 336 lines **on top of** a port and a shared contract that already existed, against 550 on MongoDB when the port, the service rewrite and that contract were also being written. The shared contract ran against Postgres without a change to it. Postgres also needed parity and recorded checks that the MongoDB move never had.

### What it showed

- **The layer's promise held for this module.** The contract written for the MongoDB adapter passed on Postgres unchanged: 11 of 11 on a throwaway PostgreSQL 18 and on Neon `preview` through its pooled endpoint. On the direct endpoint it passed in three runs and failed one timing test once (555 ms against a bound of 550, with the right error): the bound had no allowance for a remote server's round trips. With a measured allowance for those round trips (about 37 ms each from this machine) it then passed six runs of six, three on each endpoint. The allowance has a price: the test still catches a limit applied three times too large, no longer always one applied twice too large, and it cannot run at all from more than about 58 ms a round trip away.
- **Same answers.** 20 parity scenarios and the module's 11 recorded HTTP responses were identical on both stores, locally and on both Neon endpoints (47 of 47 each).
- **Two real differences, pinned in the tests.** MongoDB rows carry `_id` and `__v`, Postgres rows do not; MongoDB stores the NUL character in a string, Postgres refuses it. Neither is reachable through the service today.
- **Neon's collation is not a risk for this module.** PostgreSQL 18, `C.UTF-8`, deterministic: text keys compare exactly, as on MongoDB.
- **Most of the review effort went to the test helper, not the module.** Nine commits: three builds and six review fixes, five of the six on the helper. Five security review rounds found seven ways the helper could have printed something about a hosted server or weakened TLS, all fixed before any hosted run.

### What it does not show

- **A transaction on Postgres.** There is no Postgres `TransactionPort`. Nothing here says what the money paths cost.
- **The production foundation.** No pool for the running API, no migration runner (the function here applies one named file and keeps no record), no boot refusal, no selection of an adapter at run time. That is #6408. So "paid once" above is a floor for the test side, not the one-off cost of Stage 2.
- **A dual run or a data copy.**
- **A larger module.** One model, three port methods, a handful of rows. The parity test's cost will not scale with the number of calls in a simple way, and nobody has measured a second module.

### Limits

- One module, on one hosted database. Multiplying 1,371 by the number of modules would be wrong in both directions: a larger module has more to check, and a second module would reuse the generic part of the tests.
- The parity and recorded tests do not run in CI. They need both stores at once and were run by hand.
- Time is not given: an agent did the work, which says nothing about an engineer's time.

## Measured: one money path end to end on Postgres, the daily check-in claim (#6602)

Dated 17 Nov 2026. Asked for by the founder's decision of 16 Nov ("next: A", #6529): after `app-chrome`, what does a money path cost on Postgres, inside a transaction? The daily check-in claim was chosen because its points already went through a port (#6558).

The work is eight pull requests: seven merged (#6606, #6607, #6612, #6627, #6636, #6621, #6629) and one waiting for the founder's word (#6633, two commits, `90a5b48d4` and `54d413435`; it adds two files under locked `apps/api/src/point/`). A ninth, #6632, was closed by GitHub when its base branch was deleted, and its content was rebuilt into #6633. Lines are hand-written lines added plus deleted from `git show --numstat`, the lockfile and the generated lists apart (**M**); splits and ratios are **D**; "paid once" against "per module" is a judgement (**J**). A second agent recomputed every figure from the commits before reading the first count, and the two agree to the line.

**Nothing in the running API reads Postgres.** The Postgres adapters are constructed only by tests. What is measured is a tested, unwired Postgres version of the claim. The wiring, the pool sizing and the move of `app-chrome` to the same library are still owed.

### What it cost

| Piece                                                                                     |      Lines | Paid (J)                                              |
| ----------------------------------------------------------------------------------------- | ---------: | ----------------------------------------------------- |
| #6606, the check-in rows behind a port on MongoDB, with the shared contract               |      1,079 | per module                                            |
| #6627 and #6636, the first-claim fence: a fix for a defect this work found (#6610)        |      1,002 | per module here; a later module does not repeat it    |
| #6633 first commit, the rows, the fence and the Point row on Postgres, with contract runs |      2,013 | per module, less 136 lines of helpers that are shared |
| #6633 second commit, the real claim on Postgres beside MongoDB, with forced contention    |      3,619 | per module                                            |
| #6612, Prisma 7.10.1 in the API                                                           |        341 | once                                                  |
| #6621, the transaction adapter on Prisma (the Mac Studio)                                 |      1,909 | once                                                  |
| #6629, the pool's redaction (the Mac Studio)                                              |      1,288 | once                                                  |
| #6607, the test helper refuses five variables                                             |        117 | once                                                  |
| **Whole path**                                                                            | **11,368** | 7,577 per module and 3,791 once, as bucketed          |

- **By kind:** production code 1,853; tests and test support 9,050; SQL migrations 218; documents 185; other 62. Four fifths of the lines are the tests that show no points are lost or doubled.
- **The total is a floor.** Outside it, already merged and also paid once: the Postgres settings, pool and boot refusal of #6408 (#6597, #6609, #6619, #6623: 1,672 lines) and the Point port (#6570, #6572, #6585: 1,272). With both the path is 14,312 lines. Work that was thrown away is in no total: the first versions on Kysely, replaced when the library decision changed to Prisma on 16 Nov, and #6632.
- **"Per module" is a ceiling.** About 1,000 of its 7,577 lines are the defect fix and its tests on the MongoDB side (#6627 and #6636).
- **Locked code:** 735 of the lines are in `apps/api/src/point/` (the Point adapter, 222, and its contract run, 513). Both files are new.

### The Postgres side alone, next to app-chrome

|                                          | Adapters and migrations | With the contract runs | With the claim-level tests |
| ---------------------------------------- | ----------------------: | ---------------------: | -------------------------: |
| `app-chrome` (3 port methods, 1 table)   |       196 (65 a method) |     336 (112 a method) |                      1,371 |
| Check-in and Point (9 methods, 2 tables) |       733 (81 a method) |   1,862 (207 a method) |                      5,481 |

The per-method figures are derived (**D**). The last column is not like for like: for `app-chrome` it is parity and recorded HTTP responses; here it is the real claim under contention (a claim spec of 1,638 lines, a mutants spec of 658, a parity spec of 602 and a harness of 721). A money path needs that kind of test and a plain module does not.

### Against the earlier per-call rates

The fair comparison with the 91.7 (`notification`) and 106.8 (`partner`) lines per moved call above is the MongoDB move alone, #6606: 215.8 lines per moved call with its contract suite, over 5 calls. That is about twice the earlier rate, on a small folder (which inflates a per-call rate, as said above) and a merged pull request against throwaway branches. Dividing the whole path by its calls gives a much larger number that means nothing next to those rates: it holds a second store, a defect fix and shared plumbing.

### What it showed

- **The layer's promise held for a money path.** Both shared contracts passed on Postgres unchanged (97 cases with the duplicate-name helper's own spec, also under `Asia/Bangkok` and `America/New_York`), and the real claim service ran on Postgres without a change to it.
- **It found a defect in production behaviour.** A member's first claims for two adjacent days, sent at once, were both recorded as Day 1: 5 + 5 points where 5 + 10 was due (#6610). It had been there since the claim was written and was found by a test that forces the overlap. Fixed on MongoDB in #6627, and the same fence is what makes the claim correct on Postgres.
- **The library has four behaviours the code now works around, each pinned by a test.** A bound date is sent without its offset (7 hours early under Bangkok time); a date read back loses its offset; `NaN` and infinite numbers are sent as null; and the isolation level has to be set inside the transaction. The first was missed by a reviewer who read the library's source and judged it safe; a test showed the shift.
- **Review effort:** at least 14 review rounds over the nine pull requests, three of them FAIL (#6612, #6621, #6629), each fixed before merge. All reviews and recounts are agents reviewing agents' work.
- **On Neon `preview`, both endpoints, the claim is correct under contention** (34 of 36 cases pass on each; every case about who is granted what passes): 100 claims at once for one member give one grant and 99 re-runs; first claims for two adjacent days never both record Day 1.
- **And it is slower than the pool allows for a burst.** The 2 failing cases are capacity. With 10 connections and a 5 second wait, 200 claims sent at one instant leave 48 (pooled) to 75 (direct) refused; each refused claim wrote nothing. One claim holds a connection for about a third of a second from this machine, so 10 connections serve about 30 claims a second. This is a sizing rule for Stage 2 (#6408), not a cost.

### What it does not show

- **The claim wired into the running API**, a dual run, or a data copy.
- **A production-sized pool**, several API instances at once, or a region nearer to Neon than this machine (about 37 ms a round trip).
- **A larger money module.** The check-in claim has 8 model calls. `withdraw` has 199 and `point` 188, all in locked files.
- **An engineer's time.** The path took about 10 hours of calendar time, with several agents working in parallel on two machines and one change of library in the middle. That is not effort.

### Limits

- One money path. Multiplying 7,577 by the number of money modules would be wrong in both directions: a larger module has more to prove, and it reuses the harness, the helpers and the patterns paid for here.
- The claim-level tests do not run in CI: they need both stores at once and were run by hand, locally and on Neon `preview`.
- #6633 is not merged. If it changes in review, the figures for its two commits change with it.

## The options (for the founder)

Status: the planner's draft for a decision. Nothing here is decided. This section holds no count that moves. Every number of every option is in the "Options" section of [stage-1-modules.md](stage-1-modules.md), which is regenerated with the scan. Below, "row a" to "row d4" mean the rows of that section with those letters: a is all remaining calls; b1 and b2 split them into calls outside and inside locked files; c1 and c2 split them into calls in folders with no session call and in folders with at least one; d1 to d4 give the units (a model in a folder, or a model name across the API) that remain to be ported, as a range of Parts. A test fails if this section states a count of modules or calls.

### What is known and what is not

- Known (measured): the number of remaining model calls, and how many are in locked files and pass a session, are in the generated list. The three rates at the top of this page are measured on small, non-money code.
- Known (measured, five points): lines per moved call run from 25 to 90 without contract suites and from 53 to 183 with them. A money module, like for like, cost 1.46 times (without) and 1.34 times (with) the page's rates, plus about 53 lines per moved call of money tests.
- Known, with a limit: that module did not move the ledger write, because the ledger port belongs in the locked `apps/api/src/point/**`. "Cost tracks models better than calls" is weak evidence (spread 1.7 on four points, 3.1 on five).
- Not known: production usage (the census script of #6539 is merged and waits for a person to run it; it counts per collection, not per route), the Postgres side (Stage 2), the money rate on locked code, and how fast Parts get merged.
- Not known: whether other plain folders cost what `admin/search` did. One plain folder was measured, not three. In #6540, ten candidate folders were judged by reading and search, not by trying them; most raised a port-design question (hydrated document or plain row; duplicate-key result; leases; models owned by another module). That was not counted for every folder with no session call.
- Also: the Stage 0 scans count transactions low once a module is on the transaction port (#6551), so the "passing a session" counts for moved folders run low.

### The options

| Option                                                                 | What it means                                                                                               | What it would save or change                                                                                                                                      | What has to be found out first                                                                                                                                               | Risk                                                                                                                                                                                                                |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Carry on, whole API, money last                                     | The Plan as written (#6395 is the layer): move every folder, the folders in locked files at the end.        | Nothing is saved. The size is row a, on the three rates.                                                                                                          | Nothing new, but the size is a wide range and the money rate on locked code is not measured.                                                                                 | The part in locked files (row b2), which only the founder merges and where the one money measurement cost more, is met last, when the plan is hardest to change.                                                    |
| 2. Carry on, money and locked code first                               | The same work as 1, in another order: row b2 first (the founder merges it), row b1 after.                   | Saves no Parts. It moves the money measurement to the start, while row b1 can still be re-planned.                                                                | The ledger port and one real money measurement on locked code: #6558 (a founder decision, "ledger: A", B or C). The Plan for the quest, point and check-in modules is #6403. | The founder's review is the bottleneck for row b2. A bad money rate may arrive early, which is the point.                                                                                                           |
| 3. Retire before moving                                                | Delete what production does not use instead of moving it.                                                   | Removes calls from every row. How many is unknown: no usage figure exists.                                                                                        | The census run, #6539. Route usage has no ticket yet and cannot come from the database.                                                                                      | A rarely used route can be a needed one (a yearly job, a legacy client). A person has to decide each deletion.                                                                                                      |
| 4. Fewer, wider ports                                                  | One port per model across the API (rows d2 and d4) instead of one per module and model (rows d1 and d3).    | The unit count falls from rows d1 and d3 to rows d2 and d4. The saving in Parts is weak evidence and is likely overstated: see "Reading the per-unit rows" below. | The question is put to the owner of the layer on #6529 and #6306; there is no separate ticket. Whether the lint and injection rules allow a port shared by modules.          | Couples modules through one port, so a change for one module touches the others. A port for a model that many modules use is expected to be large (not measured; expected from its number of methods). Never built. |
| 5. Settle the port questions once, then measure two more plain folders | Decide: hydrated document or plain row; the duplicate-key result; leases. Then move two more plain folders. | Turns the plain-read rate (row c1) from one point into a rate. May cut or raise it; it is not known which.                                                        | The three decisions, taken by the layer's owner, not the founder: #6557.                                                                                                     | Two more points are still few. The decisions bind every later module.                                                                                                                                               |
| 6. Stop the move and keep MongoDB                                      | Keep the API as it is. The Stage 0 findings stay useful.                                                    | Removes all of rows a to d4 and the whole of Stage 2.                                                                                                             | Nothing measured, but the reason for the Neon move has to be weighed against its size.                                                                                       | The reason for the move is not met. The modules already moved stay as they are, on MongoDB.                                                                                                                         |

### Reading the per-unit rows (option 4)

Rows d1 and d2 use a band of 143 to 243 lines per model without contract suites and 335 to 550 with them. Read these four things before using them:

- The band comes from four small plain modules. It leaves out the one money module measured, `daily-checkin`, which cost 450 and 892 lines per model without its money tests, well above the top of the band (243 and 550). Rows d3 and d4 put it in.
- The large folders have more calls per model than anything in the band. The four points have 2 to 8 calls per model. The generated list shows the calls per model of the ten largest folders; a figure above 8 is more than any of the four points has. A port with more methods costs more, so for those folders the per-model reading is likely low (an expectation, not a measurement).
- A port per model across the whole API was never built. Rows d2 and d4 assume it costs what a port inside one module costs.
- So the lowest figures in rows d1 to d4 are not a credible size for the layer. They show what option 4 might save, at most; they are not an estimate of the work.

### Which options combine

- 2, 3, 4 and 5 do not exclude each other. 3 shrinks the scope of 1 and 2, 4 changes the unit, 5 measures the rate that 1, 2 and 4 use.
- 1 and 2 are the same work in two orders: choose one.
- 6 is against all the others. If 6 is chosen, 3 and 5 still have value on their own (a smaller API, settled rules), and the others stop.

### Recommendation (planner's draft)

The recommendation is an order of work, not a size or a date: run the census (#6539) and settle the port questions (#6557) together with the ledger port and one money measurement on locked code (#6558), which is options 3, 5 and 2; keep #6395 moving on plain modules meanwhile; and decide between continuing and stopping when those two sets of numbers exist.

What "keep #6395 moving" commits the founder to, from facts only:

- #6395 is the Mac Studio's ticket and continues at its own pace. The modules it moves are small plain ones; the generated list shows which folders are behind the layer.
- A module behind the layer still runs on MongoDB. If the move stops, nothing has to be undone, so that work is not lost. Its only use is the move, so its cost is spent for nothing if the founder stops.
- No Stage 1 ticket beyond #6395 is opened before he decides. That is recorded on #6306.

In plain terms: two things decide the size, and neither is known. The first is how much of the API production uses (the census). The second is what a money module costs on locked code, and what a plain module costs once the port questions are answered. What each costs in elapsed time is known only in part:

- The census script and its runbook are merged. A person has to run it, on the founder's go, with a read-only database user. How long that takes to arrange is not known. It gives counts per collection and module folder, not per route, so route usage still needs another source.
- The two measured folders took a builder about 10 minutes of machine time (`admin/search`) and about 2.5 hours (`daily-checkin`), on throwaway branches and without review rounds. The planner's count for the pull requests this machine merged on 15 Nov 2026, not re-derived here, is one to four review rounds each. The three small modules of #6511 merged as one pull request.
- The ledger port needs a merge by the founder in a locked folder. The time it takes to arrive is his.

No date can be given today. There is no reliable rate of merged Parts: the modules moved so far are all small, and the two measurements are not a throughput. A date becomes possible when three things exist: a rate for plain folders from more than one point, a money rate on locked code, and the census.

What would change this recommendation: a census showing most of the API unused (then option 3 first, and the size falls); a money measurement on locked code far above the page's rates (then the decision between continuing and stopping is nearer, and option 6 deserves a real look); the layer's owner confirming that wider ports are allowed and cheap (then option 4 joins the first step); or the founder wanting a date before any measurement (then the answer is a range with these limits, not a point).

### What this page cannot tell you

- **How the money core divides.** Money here is two systems: points, in the Point collection, and cash, in Conversion rows with the referral payouts, wallet adjustments and withdrawals beside them. The ledger ticket (#6558) was written for the first only, and the first writer it named (the referral bonus writers) turned out to write cash, not points: that part of it is being redone from a table of every writer of each. Until that table exists, "the ledger port" in the recommendation means a decision still to be shaped, not a design.

- The Postgres side. Stage 2 is not measured at all, so every figure here is the cost of the layer only.
- The throughput. There is no reliable rate of Parts merged per week, only the facts above.
- The money rate on locked code. The one money module measured did not move the ledger write.
- Route usage. The census counts per collection; the database cannot give per-route counts.
- The transaction share of moved folders. The Stage 0 scans under-count transactions once a module is on the transaction port (#6551), so the "passing a session" counts for those folders run low.
