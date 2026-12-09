---
type: Directive
title: Data-access pattern
description: How a module moves behind the data-access layer for the Neon move (#6395) — port, MongoDB adapter, shared contract, lint list, inventories, recorded responses and the order of a Part, with the files to copy.
tags: [audience:internal, practice]
timestamp: 2026-12-07T00:00:00Z
---

# Data-access pattern

The database moves to Neon Postgres behind a data-access layer
([neon](../platform/neon.md), #6395). A module behind the layer reaches
MongoDB only through its own MongoDB adapter, and its services see a port.
A Postgres adapter will run the same contract suite as the MongoDB one, so
the two cannot drift. #6396 onward copies this pattern.

## Fast-track rules in force (7 Dec 2026, founder decision `1A 2A 3A`)

The founder approved [fast-track-plan.md](../../docs/migration/fast-track-plan.md)
(`1A 2A 3A 4A`) on 7 Dec 2026. Where the older per-Part rules below conflict
with these three rules, these rules win for all remaining migration work:

- **`1A` — Remaining Stage 1 (`44` files / `543` calls):**
  - Do **not** create new MongoDB wire-command JSON recordings (`PR A`) or
    unwired adapter-only PRs (`PR B`).
  - Ship **1 batched PR per domain** (Batches B1–B10 in
    [fast-track-plan.md](../../docs/migration/fast-track-plan.md)) with
    real-Mongo contract tests; keep full concurrency/contention tests on
    **Tier 1 money paths** (`withdraw`, `point`, `referrals`, `rewards`,
    `wallets`, `conversion ingest`, `daily-checkin`, `gogopass`).
  - Use `locked: B` (one founder sign-off per reviewed domain batch).
  - Do **not** run `--totals` per PR (`#6667`): regenerate only touched shard
    files under `docs/migration/call-sites/` per PR and refresh totals once at
    phase close.
- **`2A` — Stage 2 Shared Core-Table Postgres Repositories:**
  - Do **not** duplicate Postgres adapters per module folder for shared tables
    (`Offer`, `User`, `Conversion`, `Withdraw`, `Point`, `Brand`, `Quest`,
    `FeeRate`, `Deeplink`, `MissionOrder`, `Membership`, `UserMyCashback`,
    `WalletAdjustment`, `Category`, `UserAdmin`).
  - Build one canonical Postgres repository per core table under
    `apps/api/src/data-access/postgres/repos/` and wire module ports as thin
    delegates onto it.
  - Right-size Stage 2 tests: Tier 1 money paths keep full Postgres contract +
    forced-contention + Mongo-vs-Postgres parity tests; Tier 2 CRUD/content/admin
    modules run shared port contracts on Postgres + HTTP smoke tests (skip
    hand-written 1,000-line dual-store parity harnesses and manual mutants per
    CRUD module).
- **`3A` — Postgres Query Layer Transition (Prisma 7.10.1 → Direct `pg`):**
  - Replace the Prisma 7.10.1 raw-SQL wrapper with direct `pg` (`pg.Pool` /
    `PoolClient` + thin typed SQL helpers) in a dedicated Phase 2 foundation PR
    while only 15 adapters exist. Until that PR merges, existing adapters still
    compile against Prisma 7.10.1; do **not** add new Prisma-dependent adapters
    before that PR lands.

## Behind the layer today

| Part      | Modules                                  | Port                                                                        |
| --------- | ---------------------------------------- | --------------------------------------------------------------------------- |
| 3 (#6511) | `countries`, `app-chrome`, `home-layout` | `CountriesPort`, `AppChromePort`, `HomeLayoutPort`                          |
| 4 (#6517) | `app-open-popup`, `floating-widget`      | `AppOpenPopupPort`, `FloatingWidgetPort` (writes through `TransactionPort`) |
| 5 (#6522) | `ads` (the permit collection only)       | `RewardedAdPermitPort`                                                      |

Part 1 (#6475) added `TransactionPort` and the lint. Part 2 (#6483) recorded
the responses every later Part must keep. #6519 hardened the lint and made
the transaction token's session private, and #6525 made the lint refuse any
reference outside an adapter.

## The Postgres library (Stage 3A: direct `pg`, formerly Prisma 7.10.1)

Stage 3A replaced Prisma (`@prisma/client`, `@prisma/adapter-pg`, `prisma`,
`apps/api/prisma/`, and the `prisma:compile` build step) with direct `pg` via
`src/data-access/postgres/pg-sql.ts`. The historical notes below record the
original #6602 Prisma 7.10.1 setup.

The founder initially decided on 16 Nov 2026 (D6 on #6341) that the PostgreSQL
side uses Prisma, not Kysely on `pg` (the recommendation in
[S0.6](../../docs/migration/stage-0-evidence.md), which stays as the record of
that run). The first step (#6602) was only the dependency. Nothing in that step
ran on Neon.

- **In the PR:** `prisma`, `@prisma/client` and `@prisma/adapter-pg`, each at
  exactly 7.10.1, in `apps/api`; `apps/api/prisma/schema.prisma` with a
  generator and a datasource and no models; the `prisma:generate` script; and
  `apps/api/src/data-access/postgres/prisma-client.spec.ts` (later removed in
  Stage 3A), which generated the client itself and ran it over
  `@prisma/adapter-pg` on the throwaway PostgreSQL 19.
- **Not in the PR:** an adapter, a Nest provider, a model, a migration, or any
  `src/` file that imports the client. Tables are still made by the
  hand-written SQL migrations; Prisma Migrate is not used.
- **Kysely is gone.** No Postgres code uses it. The first adapter written,
  `app-chrome.postgres.adapter.ts`, was moved from Kysely to Prisma's raw
  client in #6602 step P4, and `kysely` is no longer declared. `pg` stays
  declared: the pool is a `pg` pool, and `@prisma/adapter-pg` runs on it.

**What the library test found (#6341).** Prisma 7.10.1 ran the nine-case
library test on 16 Nov 2026 locally and on the Neon `preview` branch through
both the pooled and the direct endpoint. The results are on issue #6341. The
Prisma section of `spikes/neon-library-test/RESULTS.md` is on the branch
`spike/neon-library-test-prisma-6341` and covers the local run only.

- **Isolation level goes through the pooled endpoint only.** The session-state
  case passes through the pooled endpoint. Locally and through the direct
  endpoint it fails: Prisma sends the isolation level as a second statement
  (`BEGIN`, then `SET TRANSACTION ISOLATION LEVEL ...`), and after the commit the
  server lists `transaction_isolation` with source `session`, with its value back
  at read committed. So a transaction that sets an isolation level
  (`$transaction(fn, { isolationLevel })`) must use the pooled endpoint.
- A conflict at COMMIT arrives as a bare adapter error with the SQLSTATE at
  `error.cause.originalCode`: from a raw statement under `P2010`, from a model
  query under `P2034`.
- Prisma's `timeout` does not stop a statement that waits on a row lock, so a
  server-side `lock_timeout` is needed.
- Amounts come back as a `Decimal` without scale, so read them as text.
- CHECK constraints and collations cannot be declared in the schema file and
  stay in hand-written SQL migrations.
- A partial unique index needs a preview feature.

**Generating the client.** `npm run prisma:generate -w gogocash-api` writes it to
`apps/api/node_modules/.generated/prisma` (git-ignored). Nothing runs it at
install: the root `postinstall` stays admin-only, because
`apps/admin/Dockerfile` copies only `apps/admin` before `npm ci` and a step for
another workspace fails that build (a test in
`scripts/dependency-hygiene.test.mjs` pins it). The PostgreSQL specs run the
script in `beforeAll`, so the client is never missing and never older than
`schema.prisma`, whatever `node_modules` cache CI restored. No file imports the
generated client's types, so `tsc` passes on a tree where it was never
generated. `PostgresTransactionAdapter` uses a structural type,
`PostgresTransactionClient`, and loads the client with a run-time `require()`
the first time a pool is used, which the transaction provider does at boot
when `DATA_STORE=postgres`. The script downloads no binary: it points the CLI
at a stub for the schema engine, which `prisma generate` never runs. Run
`npx prisma migrate ...` or `db pull` without the stub and the CLI fetches the
real engine.

**The image (#6408 PR B).** `npm run prisma:compile -w gogocash-api` runs
`prisma:generate`, then compiles every generated `.ts` to `.js` next to it with
swc. Node refuses to load a `.ts` file from `node_modules`
(`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so built code loads the `.js`
(`generatedClientFile`) and Jest, `npm start` and the specs load the `.ts`.
`importFileExtension = ""` in the generator lets one set of files serve both:
the generator's default follows tsconfig's `allowImportingTsExtensions` and
writes `./enums.ts` specifiers, which swc keeps as written. The code loads it
with `require()`, not `import()`: `.swcrc` keeps `import()` native in the
built code, and Node's import of the compiled CommonJS client does not see its
named exports. `apps/api/Dockerfile` runs the step in the build stage, after
the hidden-code scan, and the runtime stage copies the result with
`apps/api/node_modules`. `prisma generate` empties its output folder first, so
any regenerate, such as a spec's `beforeAll`, removes the compiled `.js` and
none can shadow a newer `.ts`. CI needs no step: the specs that load the client
generate it in `beforeAll`, and nothing in CI loads a compiled client.

**Image size (follow-up for the first adapter PR).** The API image copies the
whole build-stage `node_modules`, so the 95 development packages the lockfile
gains (the Prisma CLI, its studio, `mysql2`, and alpha versions of `@visx/*`)
would ship in the runtime image. Pruning them belongs to the first adapter PR.
`elkjs` (EPL-2.0) is development-only.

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
sends. The reviewer compares every adapter call with main. A missing guard,
such as a precondition or a version bump the old write did not send, is
never added by the move. It is fixed before the move, in its own fix-first
PR on today's code with its own test, and the move that follows is call for
call.

**Plain rows, intent writes (#6557).** A port returns plain rows, never a
database document. A read that was lean stays `.lean()`. A read that was
hydrated stays hydrated, so the schema's casts still apply, and returns
`.toObject()`.

- **`toObject()` is the value the service saw only when the schema has no
  nested path, getter, transform or Map.** Otherwise the two can differ: a
  nested path with no stored value reads as `{}` on the document and is left
  out of `toObject()`, so `row.nested.x` throws where `doc.nested.x` was
  `undefined`. There the Part proves equality field by field, and the
  recordings, made before the move, include a row with every optional field
  absent.
- **`expectPlainRow`:** every contract calls it on every method that returns
  rows (it lands with #6557 Q1A). It means "no document methods", not a
  store-neutral row: ids are still `ObjectId`. It cannot see the differences
  above; the recordings can.
- **A load, change and save becomes one intent method that sends one
  update.** Where the service decides on what it read (a status, a version,
  a merged array), the method takes that state as a precondition and answers
  `'stale'` when another write moved first. The precondition is the field the
  decision read, or an integer version the adapter owns (`__v` on MongoDB, a
  `version` column on Postgres). Never `updatedAt`: two writes in one
  millisecond share it, and a JavaScript `Date` drops the microseconds
  Postgres keeps. Otherwise the method sends a plain `$set` of the changed
  fields, which is what the save sent. Name port and service methods by
  intent, never `save`: Q1A's lint check refuses `.save(` in a listed module
  outside its adapter (`doc.save()`, `doc['save']()`, a `const` `'save'`
  key, `.call(`, `.apply(` and `.bind(`; see "The lint list and named
  exceptions" below for what it covers and misses).
- **The move keeps the save's guard and today's version bumps exactly.**
  Mongoose puts `__v` in a save's filter only for some array writes, such as
  replacing an array or writing an element by position, so a save that
  changes only scalar fields sends no guard, and the move adds none. The
  adapter owns the version, but that is no licence to add bumps: in
  `admin/discover`, `addItem` bumps `__v` and `updateItem` and `deleteItem`
  do not, and the moved methods do the same. Making every write bump is a
  fix-first PR with its own test.
- **Validators:** `updateOne` validates only with `runValidators: true`, and
  only the paths in the update. Pass it where the save relied on the
  schema's validators, as `floating-widget` does.
- **`'stale'` and missing are the same zero rows.** `updateOne({ _id, __v })`
  and `UPDATE ... WHERE id = $1 AND version = $2` both match nothing for a
  deleted row and for a moved version. Where the old code told them apart (a
  `DocumentNotFoundError` against a `VersionError`), the port does too, with
  a second read.
- **Read then write inside a run:** on MongoDB, two concurrent runs that
  read a row and then write it conflict, and the driver re-runs one. On
  Postgres at its default isolation both commit and the second write
  overwrites the first, a lost update, unless the read takes `FOR UPDATE` or
  the write carries a precondition. A store-neutral contract test, in which
  two concurrent runs read then write one row and neither effect is lost,
  lands in `transaction.contract.ts` with Q1A.

The worked example is Q1B's move of `admin/discover`. Its reorder replaces
the items array, so Mongoose guards that save with `__v`, and the save
validated each item's required `offer_id`. The adapter sends the same query
and runs the same validators:

```ts
const result = await this.sectionModel.updateOne(
  { _id: id, __v: version },
  { $set: { items }, $inc: { __v: 1 } }, // Mongoose adds updatedAt, as the save did
  { runValidators: true },
);
// Zero rows is 'stale': the save's VersionError did not tell a deleted section apart.
return result.matchedCount === 1 ? "replaced" : "stale";
```

Skip the update only when neither any item's position nor its stored
`sort_order` would change (every position already holds the same
`offer_id`, `custom_title` and `sort_order` that the reorder would
store), as the old `save()` did: `__v` and `updatedAt` stay unchanged, no
activity row is written, and the request still answers 200. When a
reorder keeps the same order but changes a stored `sort_order` (for
example, an added item still storing `999`), send the guarded update as
today.

The reason for the rule: Postgres has no live document to save, and an
explicit update is one `UPDATE ... WHERE` on both stores.

**Named results, not error codes.** Outside an adapter, no code reads a
store's error code; the lint refuses 11000 and 11001 there, except where
`scripts/lint-model-injection.mjs` names an exception. (The Point reversal's
11000 read moved into `MongoAdDoubleLedgerAdapter` in #6403 Part 14a.) Test
support under a `testing/` folder may use the codes, since an in-memory
stand-in for MongoDB raises MongoDB's own error. Outside a transaction, a
write that a unique index refuses comes back as a named result:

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

**`insertOnce`: "exists" is an answer, a store duplicate is a throw
(#6557).** The Point port's planned `insertOnce(row, tx)` returns
`{ row, created: false }` for a row it can see, in a run and out of one: the
upsert on the key matches it and raises nothing. With a token it throws only
when the store itself refuses the write as a duplicate: it poisons the token
with `duplicateIn` and throws `PointKeyTakenError`, as `PointPort.insert`
does. With `null`, a store duplicate returns the winner with
`created: false`. A transient write conflict re-runs the run, as today.
Every later insert-if-absent write follows the same rule.

- **The lost race may give either outcome, per adapter.** When two writers
  race on a new key, MongoDB gives the loser a duplicate error, or a write
  conflict and a re-run. Postgres's `INSERT ... ON CONFLICT DO NOTHING`
  makes the loser wait, then do nothing, with no error. The contract's
  lost-race case accepts `created: false` or `PointKeyTakenError` from
  `run`, and pins which one each adapter gives.
- **A Postgres adapter** states that `run` is READ COMMITTED and tests it,
  or uses a form that returns the row itself: at REPEATABLE READ the read
  that follows cannot see the winner's row.
- **Why not throw on "exists":** every replay of an award already written
  would then fail. The caller checks the row it gets back instead (the Point
  callers keep `assertSamePointLedgerEffect`), so a key reused with a
  different amount still throws.

**A write for both modes takes `tx: TransactionToken | null`, never `tx?`
(#6557).** With an optional token, a write inside a run that leaves it out
commits outside the transaction and survives the run's abort, and no type
check catches it. With `TransactionToken | null`, leaving it out is a type
error, and a write outside a transaction says `null` at the call site, where
a reviewer sees it. A write that only runs in a transaction takes
`tx: TransactionToken`, as `PointPort.insert` does. Reads keep `tx?`, as
`PointPort.findByKey` does: a read outside the transaction leaves no
half-done write. A possible later check, not a rule: the lint could refuse a
literal `null` token inside a `run` callback. It matters more on Postgres,
where a `null` write goes out on another connection and can wait, until a
timeout, on a row the run itself holds.

**Leases (#6557 Q3).** A named lease, one record that says which process
may run a job, goes through `LeasePort` in `data-access`: `acquire`,
`renew`, `release`, `assertHeld`, and `assertInRun` as the first write of
each run. It lands with Q3, with the quest-score gap scan as its first
user. The port fixes the semantics, not each caller:

- **The database clock decides expiry,** so hosts with skewed clocks agree
  on whether a lease is free. MongoDB reads `$$NOW`, fixed per command. A
  Postgres adapter uses `clock_timestamp()`: `now()` is fixed when the
  transaction starts, so inside a long run it would date a renew from the
  run's start. The contract's expiry test runs inside a deliberately slow
  run. Moving a lease off the application clock is a behaviour change, named
  in the PR that makes it a `LeasePort` user.
- **Every take mints a fresh token, which is also the fencing value.** So
  `acquire` is not re-entrant: a holder that calls it again gets `null`, and
  renews with the handle it kept. "Taken", including a lost race to create
  the record, is `null`, read only in the adapter.
- **Release sets the expiry to now and keeps the record.** Nothing deletes a
  lease record.
- **Only `assertInRun` protects a write.** It always writes a changed value
  (it increments a counter), because on MongoDB an update that changes
  nothing takes no write intent and so collides with no takeover. The lease
  contract pins both halves: a takeover attempted between `assertInRun` and
  the commit cannot succeed before that run ends, and after the commit the
  taker sees the truth (if `assertInRun` renewed the lease, the taker sees
  the committed counter and expiry and does not take it). `assertHeld` is
  one read and fences nothing after it. An outside effect, such as a payment
  call or a message, is protected only by its own idempotency key.
- **The scheduler lock adopts the port only in its own money Part,** after a
  design note and Fronk's review. Today `SchedulerLockService` keeps one
  per-process UUID (`ownerToken`): while it holds the lock, each beat calls
  `renew()`, and `tryAcquire()` runs only when the process does not hold it
  (`counter` is null or the local hold expired), where it can re-take
  re-entrantly for the same owner without raising `counter`. Non-re-entrant
  `acquire` breaks only that re-entrant `tryAcquire` (not every beat), and
  its fence guards the scheduled money jobs.
- **The reconciliation lease stays outside the port.** It is founder-locked
  (`withdraw/`), shares the gap scan's collection, and stays on the
  application clock while its neighbours move to the database clock. The
  keys differ, so the mixed clocks in one collection are not a bug.

The reason: a lease's safety rests on whose clock decides expiry and what
the fence compares, and the hand-written leases today disagree on both.

**Row claims.** A lease held on a queue or domain row (an outbox, inbox or
command row, a member-merge record) is not a `LeasePort`: the claim fields
belong to the row. The module's port has a `claimNext(owner, now)` or
`claim(key, owner, now)` intent method, one compare-and-set on the row's own
status, expiry and token. It runs the shared `describeRowClaimContract`
(planned):

- a claim marks one row; a held claim is not taken again before its expiry,
  and an expired one is taken;
- completing or releasing with a stale token changes nothing;
- N due rows and N concurrent claimers claim N different rows, and none
  answers "nothing" (a Postgres adapter needs `SKIP LOCKED`);
- when the module declares an order, a single claimer drains the rows in
  that order; under concurrency neither store promises strict order.

Row claims keep the application clock that `now` passes in today, since
changing it is a behaviour change. That is a known inconsistency with the
leases' database clock, not a second principle.

**Raw collection access stays in adapters.** `model.collection`,
`connection.db` and `InjectConnection` appear only in an adapter, and each
use has a home:

- **an index readiness check at run time:** an adapter method on the
  module's port. A Postgres adapter checks the constraint by name against
  the catalog once at start and caches the answer. It is never a constant
  `true`, because the constraint exists only if its migration ran before the
  process started. The schema-migration test stays;
- **an index migration an operator runs:** a MongoDB-only script, not a port
  method, retired at the switch; its Postgres counterpart is a schema
  migration;
- **`createIndexes()` called at run time:** an adapter storage method, a
  no-op on Postgres;
- **a raw driver read, or the connection for a transaction:** an ordinary
  adapter method, and `TransactionPort`.

No new lint is needed: in a listed module the lint already refuses
`InjectConnection` and `getConnectionToken` outside adapters, and
`model.collection` needs an injected model, which it also refuses.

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
  except test support under `testing/` (#6557), and any `.save(` call:
  - **covered `.save(` forms:** a property access named `save` (`doc.save()`,
    `doc?.save()`, `doc.save?.()`, `(doc as any).save()`, `super.save()`),
    an element access with `'save'` or `` `save` `` (`doc['save']()`,
    `doc?.['save']()`), an element access with a `const` initialized to
    `'save'` or `` `save` `` (`const k = 'save'; doc[k]()`), through
    brackets, casts, `!`, `satisfies`, a comma (`(0, doc.save)()`),
    `.call(` (`doc.save.call(...)`), `.apply(` (`doc.save.apply(...)`) and
    `.bind(` (`doc.save.bind(...)`, whether called at once or stored). Bare
    `save()`, `'save'` as a string or property key, and uncalled reads of
    `.save` are allowed;
  - **missed `.save(` forms (and other document writes):**
    `Reflect.apply(doc.save, ...)` and `Reflect.get(doc, 'save')`,
    destructuring (`const { save } = doc; save()`), a `'save'` const
    imported from another file, a const copied from another const
    (`const k = 'save'; const k2 = k; doc[k2]()`), a key held in a `let`,
    `var`, parameter, property or function or built at run time, a tagged
    template (`` doc.save`...` `` or ``doc[tag`save`]()``), `.bind(`,
    `.call(` or `.apply(` reached by element access (`doc.save['call']()`)
    or alias (`const s = doc.save; s()`), and other document writes
    (`doc.updateOne(...)` or `doc.deleteOne(...)`).
    The script's header also lists what the name and code scans do not cover,
    such as a string token (`@Inject('XModel')`) or a code or helper imported
    under another name from a file it does not read.
- **Listing a module:** add it to `MODULES_BEHIND_THE_LAYER` in the Part that
  moves it.
- **Records another module owns** (founder decision, 18 Nov 2026, #6402
  question 2, option A): a module reads and writes them in its **own**
  adapter. The calls stay as they are today and move behind the layer with
  the rest of the module. The module does not wait for the ticket that owns
  those records, and takes no named exception for them. A join stays with the
  module that runs it. Every Stage 1 ticket uses this one rule.
- **Named exceptions:** a reference that has to stay outside the layer, such
  as one in a founder-locked or shared file the Part may not edit, gets a
  named exception `{ file, call, ticket, why }`. It excuses exactly one
  reference, and an exception nothing uses is a finding.
- **Exceptions today:** `floating-widget` `mongoSessionOf(tx)` for its audit
  row (#6402). `ads` read `Point` and its 11000 through exceptions until #6403
  Part 14a moved them behind `AdDoubleLedgerPort`. `countries` read
  `AdminRegion` through an exception until #6395 moved that one update into
  `MongoCountriesAdapter`.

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

**Postgres recorded replay.** Set 28 Nov 2026 at 17:50 ICT. A
`*.recorded.postgres.spec.ts` replays the module's recordings in order. The
port under test runs on Postgres. Every other port stays on MongoDB. Compare
each step's `response` byte for byte. Also compare every effect outside the
port's own store: other collections, outbound calls such as
`EmailService.sendEmail`, and admin activity. Leave the port's own store
effects out of that comparison. Those are MongoDB `commands`, its own
collection's rows, and MongoDB or Mongoose driver text in logs. PostgreSQL
cannot produce MongoDB driver output. The parity spec compares those rows on
both stores. The contract spec pins refusals by answers. Leave out steps that
inject a failure through a Mongoose spy, and races at a Mongoose seam. A
Postgres contract or parity test covers each of those steps and fails by an
answer. The PR body names every left-out step and every left-out effect key.
Never re-record, edit or delete a recording
([lesson](../../docs/agents/lessons/testing/2026-11-28-a-postgres-recorded-spec-compares-answers-not-mongodb-driver-output.md)).

Two kinds of Stage 1 recording exist. Answer-level sets replay byte for byte
on Postgres. Their effects are admin activity only: `home-layout` and
`app-open-popup` (`admin_activity_events`). Driver-level sets cannot replay
byte for byte on Postgres. `programme-rules` records `effects.commands`.
`admin-search-terms` records `commands`, `logs` and `rows`.
`admin-tracking-test-orders` records `commands` and its own rows
(`tracking_test_orders`). `admin-discover` records `saveCommands` and
`sections`. `ops-alert` records its own collections (`opsalertdeliveries`,
`partner_order_notices`, `scheduled_flow_health`, `scheduler_heartbeats`,
`shop_orders_watch_runs`, `untagged_order_alert_settings`). The #6417 Part 4b
build stopped on exactly this.

**Inventories.** Regenerate and commit them after the move, and again after
you rebase on or merge main. Two green PRs that each regenerate one can leave
main red, as #6494 and #6514 did.

- `npm run audit:mongo-feature-inventory -w gogocash-api` (the plain command,
  in every Part) updates only the per-file rows,
  [mongo-feature-inventory.rows.jsonl](../../docs/migration/mongo-feature-inventory.rows.jsonl).
  Rows move from the service to the adapter; a file's row changes when its
  entries move, and a spec compares the rows with a fresh scan. Two Parts that
  change different files' rows merge without a conflict. Two Parts in the SAME
  file conflict, or can merge cleanly into a wrong row, and a new file's row
  that lands directly before a row another Part changed conflicts too: after
  every merge of main, run the plain command again and check `git status`. With `-- --totals` it also writes
  `mongo-feature-inventory.totals.json` and the page
  [mongo-feature-inventory.md](../../docs/migration/mongo-feature-inventory.md);
  run that only on the machine that ends a merge batch, in the last pull
  request of its batch (no spec compares those two files).
  `apps/api/scripts/prove-mongo-inventory-merge.mjs` shows the merge behaviour.
- `npm run audit:call-sites -w gogocash-api` (the plain command, in every
  Part) updates only the per-file shards under
  [call-sites/](../../docs/migration/call-sites/). One shard per source file
  that has a model call,
  `{ file, module, calls, inTransaction, moved, locked, models }`.
  `stage-1-modules` sums those shards in memory; it does not have its own
  shard folder. A file's shard changes when its own calls move, and
  [call-site-inventory.spec.ts](../../apps/api/src/audit/call-site-inventory.spec.ts)
  compares the shards with a fresh scan.
  [stage-1-modules.spec.ts](../../apps/api/src/audit/stage-1-modules.spec.ts)
  asserts each module total is that sum. Two Parts that change different
  source files change different shard files, so they merge with no conflict
  and no shared count that can land wrong, including two files of the same
  module. Two Parts in the same source file conflict on that file's shard,
  or merge cleanly into a shard that is wrong by one, which
  `every shard matches the scan` fails.
  After every merge of main, run the plain command again and check `git status`.
  `npm run audit:call-sites -w gogocash-api -- --totals` also rewrites
  [call-sites.rows.jsonl](../../docs/migration/call-sites.rows.jsonl),
  [stage-1-modules.rows.jsonl](../../docs/migration/stage-1-modules.rows.jsonl),
  [call-sites.md](../../docs/migration/call-sites.md), `call-sites.totals.json`,
  [stage-1-modules.md](../../docs/migration/stage-1-modules.md) and
  `stage-1-modules.totals.json`. Run it only on the machine that ends a merge
  batch, in the last pull request of its batch. The specs compare each
  `callSiteTotalsFiles` text with a fresh scan. The copies of those six files
  on disk are still refreshed only by `--totals`, and a stale disk copy is not
  a failure.
  `apps/api/scripts/prove-inventory-merge.mjs` shows the merge behaviour.
- `npm run audit:transaction-inventory -w gogocash-api` (the plain command,
  in every Part) updates only the per-file shards under
  [tx-sites/](../../docs/migration/tx-sites/). One shard per source file that
  has a wrapper or a site, `{ file, wrappers, sites }`. A file's shard changes
  when its own sites move, and
  [transaction-inventory.spec.ts](../../apps/api/src/audit/transaction-inventory.spec.ts)
  compares the shards with a fresh scan. Two Parts that change different
  source files change different shard files, so they merge with no conflict
  and no shared count that can land wrong. Two Parts in the same source file
  conflict on that file's shard. After every merge of main, run the plain
  command again and check `git status`.
  `npm run audit:transaction-inventory -w gogocash-api -- --totals` also
  rewrites [tx-sites.json](../../docs/migration/tx-sites.json) and
  [tx-sites.md](../../docs/migration/tx-sites.md). Run it only on the machine
  that ends a merge batch, in the last pull request of its batch. No spec
  compares those two files, so they may be behind the shards.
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
4. If the Part replaces a save, record the command the driver sends for the
   old save and for the new method, with command monitoring on the real
   replica set. The two must be equal apart from values that change on every
   call, such as `updatedAt` and the driver's session fields.
5. Move the services onto the port and add the provider to the module. Route
   every construction outside the module through the adapter, and wrap the
   specs' stand-ins.
6. Add the module, and any named exceptions, to the lint list.
7. Regenerate the inventories.
8. Run the checks:
   - the recorded specs, in local time and with `TZ=UTC`;
   - the empty recordings diff;
   - the module's unit specs;
   - `src/audit` with `--no-cache`;
   - `lint:ci`, `tsc`, `knip` and the founder-lock check.
9. Run mutants on the adapter and the services: drop a filter, flip an
   operator, swallow an error, bypass the port. Report the test that kills
   each one ([mutation](../testing/mutation.md)).
10. Open a Draft PR whose body starts `Part of #<ticket>` for the card's own
    ticket, for example `Part of #6403`; the claim-lock tooling finds a claim
    by that line. The PR records the red and green runs, the recorded run,
    any save's two commands, the checks and the mutants. It gets a fresh
    review, and merges only after the review passes and the gate is green.
