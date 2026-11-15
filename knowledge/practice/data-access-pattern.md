---
type: Directive
title: Data-access pattern
description: How a module moves behind the data-access layer for the Neon move (#6395) — port, MongoDB adapter, shared contract, lint list, inventories, recorded responses and the order of a Part, with the files to copy.
tags: [audience:internal, practice]
timestamp: 2026-11-15T00:00:00Z
---

# Data-access pattern

The database moves to Neon Postgres behind a data-access layer
([neon](../platform/neon.md), #6395). A module behind the layer reaches
MongoDB only through its own MongoDB adapter, and its services see a port.
A Postgres adapter will run the same contract suite as the MongoDB one, so
the two cannot drift. #6396 onward copies this pattern.

## Behind the layer today

| Part | Modules | Port |
| --- | --- | --- |
| 3 (#6511) | `countries`, `app-chrome`, `home-layout` | `CountriesPort`, `AppChromePort`, `HomeLayoutPort` |
| 4 (#6517) | `app-open-popup`, `floating-widget` | `AppOpenPopupPort`, `FloatingWidgetPort` (writes through `TransactionPort`) |
| 5 (#6522) | `ads` (the permit collection only) | `RewardedAdPermitPort` |

Part 1 (#6475) added `TransactionPort` and the lint. Part 2 (#6483) recorded
the responses every later Part must keep. #6519 hardened the lint and made
the transaction token's session private, and #6525 made the lint refuse any
reference outside an adapter.

## Files to copy

Copy `app-open-popup` for a module without a transaction, and
`floating-widget` for one with a transaction. For a module `<m>`:

- **`<m>.port.ts`:** an abstract class `<M>Port`. It is a class, not an
  interface, so Nest can inject it by type. Its types are the plain data the
  service already uses. Its doc comments state what each method promises:
  order, duplicates, and failures. Examples:
  [countries.port.ts](../../apps/api/src/countries/countries.port.ts),
  [rewarded-ad-permit.port.ts](../../apps/api/src/ads/rewarded-ad-permit.port.ts).
- **`<m>.mongo.adapter.ts`:** `Mongo<M>Adapter extends <M>Port`, the only
  file that injects the model. It also exports `<M>_PORT_PROVIDER`
  (`{ provide: <M>Port, useClass: Mongo<M>Adapter }`), which the module lists
  in `providers`. Example:
  [app-open-popup.mongo.adapter.ts](../../apps/api/src/app-open-popup/app-open-popup.mongo.adapter.ts).
- **`<m>.port.contract.ts`:** `describe<M>PortContract(name, harness)`, the
  behaviour every adapter keeps, written against the port only. `harness` is a
  factory (`() => Harness`). The harness provides `port()`, `reset()`,
  `stored()` (rows read outside the port) and `brokenPort()`. Where the
  contract needs it, it also stores rows outside the port: ads has `store`, and
  app-open-popup has `storeLegacyThSet`. Example:
  [rewarded-ad-permit.port.contract.ts](../../apps/api/src/ads/rewarded-ad-permit.port.contract.ts).
- **`<m>.port.contract.mongo.spec.ts`:** runs the contract on a real replica
  set (`npm run test:mongo -w gogocash-api`; it skips without one). It opens a
  connection with `autoIndex: false, autoCreate: false`. It calls
  `createCollection()` and `createIndexes()`, so the unique fences are the
  server's own. It uses a random database, dropped in `afterAll`, and one test
  pins the collection name and indexes. Example:
  [app-open-popup.port.contract.mongo.spec.ts](../../apps/api/src/app-open-popup/app-open-popup.port.contract.mongo.spec.ts).
- **[mongo-port-contract.ts](../../apps/api/src/test-support/mongo-port-contract.ts):**
  - `createFailingView`: every read fails and every write is refused (the
    broken port);
  - `createSlowView`: a read passes its `maxTimeMS`;
  - `storedRows` and `isMaxTimeMSExpired`.

  The test replica set has no fail points, so a view stands in for them
  ([lesson](../../docs/agents/lessons/testing/2026-11-15-a-view-stands-in-for-fail-points-on-the-test-replica-set.md)).
- **Transactions:**
  [transaction.port.ts](../../apps/api/src/data-access/transaction.port.ts),
  [transaction.mongo.adapter.ts](../../apps/api/src/data-access/transaction.mongo.adapter.ts),
  [transaction.contract.ts](../../apps/api/src/data-access/transaction.contract.ts),
  [duplicate-key.error.ts](../../apps/api/src/data-access/duplicate-key.error.ts).

## Rules

**Same queries, call for call.** An adapter sends exactly the queries the
service sent. That means the same filters, updates, options and sort; the
same hydrated or lean reads (a hydrated read keeps the schema's casts); and
the same use of `.exec()`. A move changes where a query lives, never what it
sends. The reviewer compares every adapter call with main.

**Named results, not error codes.** Outside an adapter, no code reads a
store's error code; the lint refuses 11000 and 11001 there. The one exception
is Point-ledger code under the #6403 lint exception:
`ads/ad-double-reversal.ts:163` still reads 11000. Test support under a
`testing/` folder may use the codes, since an in-memory stand-in for MongoDB
raises MongoDB's own error. Outside a transaction, a write that a unique index
refuses comes back as a named result:
- `CountriesPort.insert` answers `'inserted' | 'duplicate'`;
- `RewardedAdPermitPort.issue` answers `'issued' | 'duplicate'`;
- `consumeDouble` answers `{ outcome: 'duplicate' }`.

Where the old code let the store's error escape, or rethrew it, decide how
the new code handles that case and pin the decision. Either the adapter does
not catch for that call, or the service throws a fixed error with the same
HTTP answer
([lesson](../../docs/agents/lessons/api/2026-11-15-a-duplicate-turned-named-result-has-no-error-to-rethrow.md)).
Any other failure throws. The contract runs every method against the broken
port, so none may answer empty, zero, `false` or a duplicate when the database
fails.

**`TransactionPort.run` and `mongoSessionOf`.** A service whose writes must
land together calls `TransactionPort.run(fn)`, with
`TRANSACTION_PORT_PROVIDER` in its module. `fn` receives an opaque token. It
may run more than once, does nothing outside the token, and never catches a
database error; the full rules are on the port. An adapter method that writes
inside the transaction takes the token and reads the session with
`mongoSessionOf(tx)`. The session is private to the adapter's file (#6519).
After a move, the service must still be a wrapper-caller row in tx-sites
([lesson](../../docs/agents/lessons/api/2026-11-15-a-service-on-the-transaction-port-must-stay-in-tx-sites.md)).

**A duplicate key inside a run ends it (#6557).** MongoDB and Postgres both
abort the whole transaction on a duplicate, so inside a run it is not a named
result. The adapter throws `DuplicateKeyError` (from
`data-access/duplicate-key.error.ts`):
`if (isMongoDuplicateKey(e)) throw duplicateIn(tx, e)`. `run` then rejects
with it after one attempt, with nothing committed, and a caller that wants a
"duplicate" answer catches it outside `run`. `duplicateIn` poisons the token:
any further use of it throws the same error at once, and `run` rejects with
it when `fn` then returns, or when a store error follows, such as a
transient error from a session `fn` took before the duplicate. An error of
`fn`'s own (a bug, a refused input) reaches the caller unchanged, since it is
the more important failure. Without that, MongoDB answers every
later write and the commit with a transient error, and the driver runs `fn`
again for up to 120 seconds. A raw 11000 that leaves `fn` also reaches the
caller as `DuplicateKeyError`. Not covered: a raw duplicate that `fn` catches
and does not rethrow still loops, because only `duplicateIn` poisons a token;
that is why `fn` never catches a database error. An insert-if-absent method
(an upsert on exactly the unique key with `$setOnInsert`; `ON CONFLICT DO
NOTHING` on Postgres) raises nothing, so it may answer `'exists'` inside a
run. The transaction contract pins all of this on real MongoDB.

**The lint list and named exceptions.**
[lint-model-injection.mjs](../../scripts/lint-model-injection.mjs) runs in
`npm run lint:ci -w gogocash-api`.
- **What it refuses:** any reference to `InjectModel`, `InjectConnection`,
  `getModelToken`, `getConnectionToken`, `mongoSessionOf`,
  `isMongoDuplicateKey`, `duplicateIn` or `isDuplicateKeyError` other than
  its own import, in any non-test file of a listed module except
  `*.mongo.adapter.ts`. A call counts, and so do an alias, a cast
  (`(mongoSessionOf as any)(tx)`), a bare value and a destructured key
  (#6525). It also refuses a numeric literal 11000 or 11001 in those files,
  except test support under `testing/` (#6557). The script's header lists
  what it does not cover, such as a string token (`@Inject('XModel')`) or a
  code or helper imported under another name from a file it does not read.
- **Listing a module:** add it to `MODULES_BEHIND_THE_LAYER` in the Part that
  moves it.
- **Named exceptions:** a reference that has to stay, such as one to a
  collection another module owns, gets a named exception
  `{ file, call, ticket, why }`. It excuses exactly one reference, and an
  exception nothing uses is a finding.
- **Exceptions today:** `countries` `AdminRegion` (#6402), `floating-widget`
  `mongoSessionOf(tx)` for its audit row (#6402), `ads` `Point` (#6403), and
  the 11000 in `ads/ad-double-reversal.ts` (#6403).

The lint's tests are in
[lint-model-injection.test.mjs](../../scripts/lint-model-injection.test.mjs).

**Construction outside the module.** Run `git grep "new <M>Service"` over
`apps/api`, including scripts, `test/` and test support, and route every
construction through the adapter. Part 3 found one in a production script,
[count-account-closure-payouts.ts](../../apps/api/scripts/count-account-closure-payouts.ts).
Existing specs keep their model stand-ins, wrap them in the real adapter
(`new Mongo<M>Adapter(model as never)`), and change no expectation. Their
assertions on model calls then check that the adapter sends what the service
sent.

**Recorded responses.** Part 2 recorded what clients see from each module
before its move. The harness is
[recorded-response.ts](../../apps/api/src/test-support/recorded-response.ts),
and the recordings are under `apps/api/src/test-support/recorded/`, one folder
per recorded set (for example `rewarded-ads/`, and `countries-iso-seed/`
beside `countries/`). Each module has one `*.recorded.mongo.spec.ts`.
During a move, never edit a
recording or the harness. The PR body shows two things on the exact head:
- every `*.recorded.mongo.spec.ts`, plus
  `src/test-support/recorded-response.spec.ts`, passing through
  `npm run test:mongo -w gogocash-api -- <specs>`, once in local time and once
  with `TZ=UTC`;
- `git diff origin/main -- apps/api/src/test-support/recorded apps/api/src/test-support/recorded-response.ts`
  coming back empty.

The `*.recorded.mongo.spec.ts` specs skip in CI, so that local run is their
only proof (`recorded-response.spec.ts` is a plain unit spec and runs in CI).

**Inventories.** Regenerate and commit them after the move, and again after
you rebase on or merge main. Two green PRs that each regenerate one can leave
main red, as #6494 and #6514 did.
- `npm run audit:mongo-feature-inventory -w gogocash-api` updates
  [mongo-feature-inventory.json](../../docs/migration/mongo-feature-inventory.json).
  Rows move from the service to the adapter; kinds and counts stay the same.
- `npm run audit:call-sites -w gogocash-api` updates
  [call-sites.md](../../docs/migration/call-sites.md). A module's model-call
  count changes when calls move or merge, and a spec compares the file with a
  fresh scan.
- `npm run audit:transaction-inventory -w gogocash-api` updates
  [tx-sites.md](../../docs/migration/tx-sites.md). It changes only when a
  transaction moves.
- `npm run audit:script-inventory -w gogocash-api` is needed only when the PR
  names a MongoDB script.

**Fake stores must not cast.** The real-MongoDB specs skip in CI, so CI sees
only the unit fakes. A fake that stands in for a collection must compare
values as MongoDB does: an ObjectId matches only an equal ObjectId, a string
only an equal string, and a Date only an equal Date.
[fake-ads-store.ts](../../apps/api/src/ads/testing/fake-ads-store.ts) used to
cast an ObjectId to its hex string, so a string member id in the daily-cap
count passed CI while real MongoDB counted 0 (mutant K6 in #6522's review).
Since #6530 it compares within one type, which
[fake-ads-store.spec.ts](../../apps/api/src/ads/testing/fake-ads-store.spec.ts)
pins. [rewarded-ad-permit.port.contract.fake.spec.ts](../../apps/api/src/ads/rewarded-ad-permit.port.contract.fake.spec.ts)
runs the port's shared contract on the real adapter over the fake, as a plain
`*.spec.ts`, so the adapter's behaviour is part of the CI gate. Copy both for
any new module's fake
([lesson](../../docs/agents/lessons/testing/2026-11-15-a-fake-store-must-not-cast-and-must-run-the-port-contract.md)).
A fake's own answers are not yet checked against MongoDB, though. #6530's
review found three behaviours with no test pinning them to MongoDB's:
`returnDocument`, a null field against a missing one, and the sort order
across types.

**Money Parts (D5).** A Part on a money path is a money Part. A money path is
one that mints, credits or debits, or counts against a cap; ads (Part 5) was
one. A money Part opens as a Draft, gets a fresh review, and is never
automerged. The owner machine merges it after a passing review and a green
`CI / CI gate` on a head that includes main.

Founder-locked paths follow rule 26 in
[gogocash-founder-decisions](../../.claude/skills/gogocash-founder-decisions/SKILL.md).
- **What it lifts:** the lock for a P0 or P1 PR on 18 globs (15 from R150,
  plus 3 from R165: `**/multi-link*`, `**/link-suggestion*`,
  `apps/api/src/admin/activity/admin-activity.actor.ts`), among them
  `apps/api/src/point/**`, which #6403 will touch.
- **What still waits for the founder:** `.depot/**`, `scripts/risk-tier.*`,
  any glob locked after 3 Nov 19:17 ICT, and a PR on a locked path that is
  neither P0 nor P1.
- **How to check:** run main's copy from a checkout of current `origin/main`,
  never the PR's own copy:
  `git diff -z --name-only --no-renames origin/main...<head> | xargs -0 -n 100 node scripts/risk-tier.mjs --founder-locked --files`.

Read
[gogocash-money-write](../../.claude/skills/gogocash-money-write/SKILL.md)
first.

## The order of a Part

1. Claim the card ([card-claim-lock](./card-claim-lock.md)). Read the module,
   its callers and its specs.
2. Write the port and the contract. Run the contract against a stub adapter
   whose methods all throw, and keep the red output. The failures must be
   behaviour failures, not a missing import. List any test that passes against
   the stub
   ([lesson](../../docs/agents/lessons/testing/2026-11-13-run-a-new-spec-against-a-throwing-stub-and-read-what-passes.md)).
3. Write the adapter, query by query, until the contract passes on
   `npm run test:mongo`.
4. Move the services onto the port and add the provider to the module. Route
   every construction outside the module through the adapter, and wrap the
   specs' stand-ins.
5. Add the module, and any named exceptions, to the lint list.
6. Regenerate the inventories.
7. Run the checks:
   - the recorded specs, in local time and with `TZ=UTC`;
   - the empty recordings diff;
   - the module's unit specs;
   - `src/audit` with `--no-cache`;
   - `lint:ci`, `tsc`, `knip` and the founder-lock check.
8. Run mutants on the adapter and the services: drop a filter, flip an
   operator, swallow an error, bypass the port. Report the test that kills
   each one ([mutation](../testing/mutation.md)).
9. Open a Draft PR whose body starts `Part of #<ticket>` for the card's own
   ticket, for example `Part of #6403`; the claim-lock tooling finds a claim
   by that line. The PR records the red and
   green runs, the recorded run, the checks and the mutants. It gets a fresh
   review, and merges only after the review passes and the gate is green.
