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

## Measured: three plain-read folders (#6540)

Status: measured on 15 Nov 2026, and only partly: **one folder of the three was finished.** The two others were not started, because each one needed a decision that a mechanical rewrite cannot make (reasons below). Marks used in this section: **M** measured by a command, **D** derived from measured numbers, **A** assumed.

The work is on a throwaway branch that is not pushed and never merged: `throwaway/6540-plain-reads`, head `bbb59742c3fad93be24e40fcebf90c2007e4704e`, one commit, `throwaway: admin/search`, on top of `origin/main` at the time. Recompute with `git show --numstat bbb59742c`.

### How the folders were chosen

Filter on `stage-1-modules.json` (M): no call passing a session, 20 to 60 calls, no moved call yet, no call in a file that matches a founder-locked glob. Eleven folders pass. They were judged by reading and by `grep` for hydrated `.save()`, duplicate-key reads (code 11000), raw `.collection` access, aggregations and the specs that use `getModelToken`. They were not each tried. The judgement is **D**.

| Folder                                         |  Calls | Why taken or rejected                                                                                                                                                                                                            |
| ---------------------------------------------- | -----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin/search`                                 |     28 | **Taken.** One service file, three models the folder owns (rules, featured terms, blacklist), no `.save()`, no raw driver, no money. Offer is owned by the offer module and stays as a named exception. It holds no aggregation. |
| `sponsor`                                      |     38 | Rejected. Ten `.save()` calls on hydrated documents, four services sharing six models, and sponsor invoices (a money path in the sense of D5).                                                                                   |
| `partner`                                      |     28 | Rejected. Two `.save()` calls, five duplicate-key reads, `QuestOutbox` owned elsewhere, models injected as `null`, and a daily point cap (a money Part, D5).                                                                     |
| `notification`                                 |     46 | Rejected for this ticket. Lease and retry rows (`findOneAndUpdate` with `sort`), a raw `model.collection` index check, `maxTimeMS`, fire-and-forget writes, five duplicate-key reads, seven specs with `getModelToken`.          |
| `notification-campaign`                        |     52 | Rejected. Same traits as `notification`; its aggregates run on ledgers that `notification` owns.                                                                                                                                 |
| `customer-billing`                             |     47 | Rejected. A billing ledger and webhook inbox with duplicate-key reads: a money Part.                                                                                                                                             |
| `admin/credit-scores`                          |     27 | Rejected. It holds the aggregations (three), but they run on `User` and `Conversion`, which other modules own. Only 8 of its 27 calls are on models it owns.                                                                     |
| `admin/dashboard`                              |     31 | Rejected. Eleven aggregations, all on models other modules own (ten models, none its own).                                                                                                                                       |
| `admin/transactions`, `admin/money-operations` | 20, 23 | Rejected. Reads of `Conversion` and `Withdraw` (money tables); `money-operations` also uses a raw collection and a duplicate-key code.                                                                                           |
| `pdpa`                                         |     31 | Rejected. 23 models, nearly all owned elsewhere.                                                                                                                                                                                 |

So the aggregation condition was not met: in this band no aggregation runs on a model the folder owns. That is a finding, not a gap in effort (**D**).

### The numbers for `admin/search`

| Item                                                                     |                                                                                            Value | Mark                                                                                        |
| ------------------------------------------------------------------------ | -----------------------------------------------------------------------------------------------: | ------------------------------------------------------------------------------------------- |
| Model calls in the folder before                                         |                                                                                               28 | M (scan)                                                                                    |
| Calls on models the folder owns, in the service before                   |                                                                                               24 | M (by hand: 12 rules, 7 terms, 5 blacklist)                                                 |
| Model calls moved (adapter calls after; the scan's "moved" went 0 to 19) |                                                                                               19 | M (`npm run audit:call-sites`, then the generated files restored)                           |
| Calls left, as one named exception (`Offer`)                             |                                                                                                4 | M                                                                                           |
| Port methods                                                             |                                                                                               19 | M                                                                                           |
| Models moved / models left as an exception                               |                                                                                            3 / 1 | M                                                                                           |
| Lines changed: service and module wiring                                 |                                                                      161 (service 155, module 6) | M (`git show --numstat`)                                                                    |
| Lines changed: existing tests                                            |                                                                                                9 | M                                                                                           |
| Lines changed: ports and adapters                                        |                                                                                              421 | M                                                                                           |
| Lines changed: contract suites                                           |                                               677 (shared contracts 428, real-MongoDB specs 249) | M                                                                                           |
| Lines changed: anything else (lint list and its one exception)           |                                                                                                8 | M                                                                                           |
| Total                                                                    |                                                                                            1,276 | M                                                                                           |
| Existing specs of the folder                                             |                     pass, with only the stand-ins wrapped in the adapter; no expectation changed | M                                                                                           |
| Time                                                                     | about 10 minutes by the shell clock from the start of the ticket to the commit, reading included | M for the clock, but short because most of it was typing; a human builder will not match it |

Not in these lines: the regenerated inventories (call sites, MongoDB feature inventory), the recorded-response specs of Part 2, the throwing-stub run, mutants, and a fake store with its contract run. The merged Parts did these, so the real cost of a Part is higher than the number here (**A**: the generated files are the same size for any folder; the other four steps were not measured).

### The rates

Without contract suites means every file except `*.port.contract*`. The merged modules' per-module lines are **D** (from `git show --numstat 0973129b1`, the three module folders only; the shared test-support and the one production script are left out, which is why they sum to 603 and 1,317, not 617 and 1,331).

| Unit            | `admin/search`, without contracts | with contracts | Merged `countries`, `app-chrome`, `home-layout`, without contracts | with contracts      |
| --------------- | --------------------------------: | -------------: | ------------------------------------------------------------------ | ------------------- |
| Per call moved  |                              31.5 |           67.2 | 54.3, 81.0, 71.5 (mean 68.9, relative spread 16 percent)           | 107.5, 183.3, 167.5 |
| Per port method |                              31.5 |           67.2 | 43.4, 60.8, 47.7 (mean 50.6, spread 15 percent)                    | 86.4, 137.5, 111.7  |
| Per model       |                             199.7 |          425.3 | 217, 243, 143 (mean 201, spread 21 percent)                        | 432, 550, 335       |

Arithmetic for `admin/search`: 599 / 19, 1,276 / 19, 599 / 3, 1,276 / 3 (**D**). Counted on the 24 calls before calls merged into shared methods, the per-call figures are 25.0 and 53.2. Per call here equals per method because each call became one method.

**Which unit predicts best.** Per model is the only unit in which `admin/search` falls inside the merged spread (199.7 against 143 to 243; 425 against 335 to 550). Per call and per method put it 54 and 38 percent below the merged mean, and outside the merged range. Within the merged modules alone, per method has the narrowest spread, so the evidence is mixed. With four data points, and with one folder holding three models while each merged module holds one, the two effects (models per folder, methods per model) cannot be separated. Treat per model as the better working unit, not as proven (**A**).

**Is a plain-read folder cheaper per call?** Yes, on this one folder: about half the merged per-call rate and about half the sample's de-mixed no-session rate shown above, with or without contracts. It is **not** cheaper per model: it is the same. The reason is that a port, an adapter and a contract harness cost about the same for each model, and `admin/search` puts 6.3 methods on each model while the merged modules put 3 to 5. A folder with many plain calls on few models is therefore cheap per call, and a folder with one call on many models is dear per call. The page already warned about this ("A per-call rate overstates a folder with many calls on one model"); this is the first measurement of it.

### The recipe (for a plain call)

1. List the folder's calls by model (the scan's per-model rows). Set aside a model another module owns: it stays as one named exception and is not ported here.
2. For each owned model, write `<m>.port.ts`: an abstract class, plain row types, and one method per distinct call (merge calls with the same filter, sort and options). Write what each method promises in a doc comment: order, missing row, duplicate.
3. Write `<m>.mongo.adapter.ts`: the constructor takes the model; each method sends exactly the old call, with the same chain (`.lean()`, `.select`, `.sort`, `.exec()` or none). Export the provider constant.
4. Write the contract (`describe<M>PortContract`) and the real-MongoDB spec from the template: collection name, indexes, a failing view for the broken port.
5. Run the contract on real MongoDB and fix the contract where the server disagrees (see below). Do not change an adapter query to make a contract pass.
6. In the service, inject the ports instead of the models, replace each call, and drop the `toObject()` calls the port now does.
7. Add the providers to the module that provides the service. Keep the model's `forFeature` entry, since the adapter needs it.
8. In the existing spec, wrap each model stand-in in the real adapter (`new Mongo<M>Adapter(model as never)`). Change no expectation.
9. Add the folder to `MODULES_BEHIND_THE_LAYER` and one named exception per foreign model.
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

So 15 of 24 calls (63 percent) are mechanical, 7 (29 percent) need one project-wide rule, and 2 (8 percent) need thought (**D**). The other steps: the three real-MongoDB specs (249 lines) were written from one template with four parameters, so they could be generated. The shared contracts (428 lines, 34 percent of the total) test behaviour and need a person. The service edit (155 lines for 24 calls) is mostly receiver renames and dropped chains; a TypeScript-compiler codemod could do the plain calls and leave a marker on the others.

What a codemod would take (not written): a script on the TypeScript compiler API that finds `this.<name>Model.<method>(...)` on an injected model, classes the call by method and chain, emits one port method per class with argument types taken from the checker, rewrites the call, and adds the provider. It cannot write the port's promises or the contract. A guess is a few hundred lines of script plus fixtures (**A**), and it would pay only if many folders look like this one, which the table above says they do not.

Friction worth recording:

- The contract's first version said an import leaves a listed blacklist term untouched and counts it as 0 modified. Real MongoDB answered 1: the likely cause is that Mongoose adds `updatedAt` to each `bulkWrite` update, so a matched term is modified (this cause was not isolated; the 1 is what the server returned). The contract and the port comment now say so. A fake store would have hidden this.
- Prettier rewrote 200 lines of `scripts/lint-model-injection.mjs` when it was run over the folder; the file is not Prettier-formatted. Run Prettier on explicit paths only.
- A duplicate blacklist term makes the store throw. The old code let it escape; the contract pins that, as the pattern asks for a decision.
- The module that provides `SearchService` is the large `AdminModule`; no new module was needed.

### Checks run on the throwaway head (M)

- Folder specs (`NODE_OPTIONS=--experimental-vm-modules npx jest src/admin/search --maxWorkers=100%`): 49 passed; the three real-MongoDB specs skip without a server.
- Contract suites on real MongoDB (`npm run test:mongo -w gogocash-api -- <the three specs>`): 3 suites, 28 tests, all passed. The runner started its own throwaway single-node replica set on loopback and removed it. It used the cached `mongod` 8.3.7 of another checkout through `MONGO_TEST_CACHE_DIR`, so nothing was downloaded.
- `npm run typecheck -w gogocash-api`: passed. `npm run lint:ci -w gogocash-api`: passed (seven modules behind the layer).
- Not run on the throwaway: `src/audit` (the generated inventories were deliberately restored, so a fresh scan would differ), recorded responses, mutants, `knip`.

### What this changes in the reading of the generated table

- Do not read the per-call Part count of a folder with many plain calls on few models as a price. It can be about half too high (one folder, **M**). Read it as an upper bound.
- For a folder of plain calls on models it owns, a per-model price (about 200 lines without contract suites, about 425 with, from four data points) fits better than a per-call one (**A**).
- The 63 "never passes a session" folders are not a uniform third of the work. In the 20 to 60 call band, one folder of eleven was plain (**D**); the others were held by hydrated saves, duplicate-key reads, leases, raw driver access, money paths or models owned elsewhere. The table cannot show these traits, so "no session" is not enough to call a folder plain.
- Nothing in the generated list, the three rates or the Part 2 options changed. The three rates above are still the figures of the generated table.
- To finish this measurement, a second and a third plain folder are needed, found by the traits above and not by the session column. An aggregation on a model the folder owns was not found in this band.
