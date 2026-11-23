# Point port: design note before any code (#6558)

Status: a design note for a founder decision. It changes no code and merges nothing. The port code, when it exists, is the founder's review and merge.

Read on `origin/main` at `8a6910a23`, 15 Nov 2026. Nothing was run: no test, no script, no database. Every claim comes from code read on that checkout, with file and line. A second reader, who did not write the note, recounted the writers and checked each row against the code; where the two differed, the note now gives the checked fact. Paths are under `apps/api/src` unless they start with `docs/`, `scripts/` or `apps/`. A line number is the line of the write call itself.

## 1. Purpose and the decision it serves

On 15 Nov 2026 the founder decided "money port: A" on #6558: build a Point port first, and move one writer in the first Draft PR, the daily check-in claim. The condition he set: check the port's shape against every writer of the Point collection before any code. This note is that check.

Points and cash are two separate systems. A member's points balance is rows in the Point collection: rows added minus rows removed, floored at zero (`PointService.getPoint`, `point/point.service.ts:1097`). Cash is Conversion rows and the rows around them. A referral bonus is cash, not points, although its files sit under `point/`. Nothing here is about cash except the second Draft (section 7).

What this note finds, in short:

- The Point collection has 10 writing sites in the API's own code (`apps/api/src`), plus 2 scripts outside it that rewrite the collection for seeding and for a database copy (section 2). A port of 2 methods covers the daily check-in claim (the first Draft). A port of 4 methods would cover 7 of the 10. The other 3 do not fit a port and are listed as misfits (section 4).
- No writer of points has a transaction token today. All four transactions that write points open their own session by hand (point service, check-in claim, quest consumer, member merge). The token only comes from `TransactionPort.run`, so moving the claim means moving its transaction too, and the other half of that transaction (the check-in row) must reach the token somehow (question 5).
- The quest award writers cannot move until the whole quest outbox transaction moves onto `TransactionPort.run` (section 4, misfit M3).

## 2. Every writer of the Point collection

### How the list was made

The list does not use folder names, file names or comments. It starts from every place that reaches the collection: `@InjectModel(Point.name)`, `Model<Point>`, a raw `collection('points')`, and a raw collection handle typed `points: { readonly collection: Collection }`. Each hit was read, and each write call was classified. Counts below are from my own commands, listed in the last section.

- Files that reach the Point collection in non-test code: 22. Of these, 18 inject the model with `@InjectModel(Point.name)`, 1 receives the model as an argument (`ads/ad-double-reversal.ts`), and 3 use a raw collection (`quest-provisional-score/quest-provisional-score.operator-runtime.ts`, `tasks/legacy-reward-reconciliation.mongo.ts`, `admin/member-merge/member-merge-record-movers.ts`).
- Row writes: 8 calls on the injected model (7 write-method calls plus one `.save()`), plus 1 raw write in the member merge and 1 raw write in the legacy script store. That is 10 writing sites.
- Outside `apps/api/src`, two scripts write the collection and are not among the 10, because no port would carry them: `apps/api/scripts/seed-quest-history.ts` (a loose model on `points`, `deleteMany` at `:91` and `insertMany` at `:212`), and `scripts/selective-sync-beta-db.sh` (lists `points` at `:39` and restores it with `mongorestore --drop`). `apps/api/scripts/audit-purchase-points-owed.ts` only reads (`find` at `:303`). No write was found in `apps/admin`, `apps/app` or `packages/`.
- Index builds on the Point collection are not row writes and are not counted: `tasks/legacy-reward-reconciliation.mongo.ts:203`, `quest-provisional-score/quest-provisional-score.indexes.ts:113` (`quest_score_point_gap_scan`).

### Writers

Locked means the file matches a founder-locked glob (`apps/api/src/point/**` is the only glob that matches any file below). "Txn" means a database transaction.

| Id  | file:line                                                                | Operation                                        | What it does                                                                                                                    | Txn                                                                                                                                                                                                                | Same transaction also writes                                                                                                                                                                                                | Idempotency                                                                                                                                                                          | Locked |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| W1  | `point/point.service.ts:598`                                             | `findOneAndUpdate`, upsert with `$setOnInsert`   | `addPointsToUser` with a key: credits points once per key (a purchase, a rewarded ad, a legacy special round, a social reward). | Never. No session passed; the method is not session-aware (comment at `:697` to `:698`).                                                                                                                           | Nothing.                                                                                                                                                                                                                    | Unique index `uniq_point_idempotency_key`. A replay is compared with `assertSamePointLedgerEffect`. A duplicate-key race (code 11000, `:625`) re-reads the winner at `:628`.         | Yes    |
| W2  | `point/point.service.ts:658`                                             | `new pointModel(...).save()`                     | `addPointsToUser` without a key: a plain document saved after a `findOne` on (user, conversion, type, action).                  | Never.                                                                                                                                                                                                             | Nothing.                                                                                                                                                                                                                    | A read before the write only. No unique index backs it.                                                                                                                              | Yes    |
| W3  | `point/point.service.ts:759`                                             | `create([row], { session })`                     | `adminCreatePoint`: an admin grants points to one member.                                                                       | Always. The method opens its own session and `withTransaction` (`:730`, `:735`).                                                                                                                                   | A User row (`$inc withdraw_lock_seq`, `:950`, in the `findOneAndUpdate` at `:948`), and an admin activity row (`adminActivity.appendRequired`, `:763`).                                                                     | A key read inside the transaction (`:736`), then the unique index. A duplicate key (`:784`) re-reads the winner after the transaction (`:788`).                                      | Yes    |
| W4  | `point/point.service.ts:1042`                                            | `findOneAndUpdate`, upsert with `$setOnInsert`   | `removePointsFromUser`: a compensating `remove` row. Key required.                                                              | Never.                                                                                                                                                                                                             | Nothing.                                                                                                                                                                                                                    | As W1 (`:1077`, `:1080`).                                                                                                                                                            | Yes    |
| W5  | `daily-checkin/daily-checkin.service.ts:462`                             | `create([effect], { session })`                  | The daily check-in claim: the points of one Bangkok day.                                                                        | Always. `claim` opens the session at `:305` and `withTransaction` at `:307`.                                                                                                                                       | Check-in rows: a fence `updateOne` on the last row (`:430`) and the day's row (`:368`).                                                                                                                                     | A key read in the session (`:453`), then `uniq_point_idempotency_key`. The check-in's own unique index `uniq_daily_checkin_user_day` turns a second claim for the day into a replay. | No     |
| W6  | `quest-task-engine/quest-task-progress.service.ts:2012`                  | `updateOne`, upsert with `$setOnInsert`, session | A quest task award or its compensation (`quest_task_v2`, may carry `referral_id`), applied by the outbox consumer.              | Always. Session from `QuestOutboxConsumerService` (`:98`, `withTransaction` `:113`).                                                                                                                               | Quest ingestion, quest, conversion state, contribution, progress and outbox rows, plus a User row (`$inc quest_task_award_lock_seq`, `:1618`). Calls at `:910`, `:1038`, `:1055`, `:1866`, `:1899`, `:2142`, outbox `:125`. | Upsert on the key, then `findOne` in the session (`:2019`) and `assertSamePointLedgerEffect`.                                                                                        | No     |
| W7  | `quest-task-engine/quest-task-progress.service.ts:2098`                  | `updateOne`, upsert, session                     | The GoGoPass bonus row of a quest award (`quest_task_v2_gogopass_bonus`).                                                       | Always, the same transaction as W6.                                                                                                                                                                                | As W6.                                                                                                                                                                                                                      | As W6 (`:2103`).                                                                                                                                                                     | No     |
| W8  | `ads/ad-double-reversal.ts:153`                                          | `updateOne`, upsert, session optional            | Takes back the rewarded-ad double of a reversed quest award (`remove` row, key ends `:compensation`).                           | Sometimes. With a session only from W6's transaction (`quest-task-progress.service.ts:2075`). Without one from `quest-outbox-consumer.service.ts:336` (after commit) and `ads/rewarded-ads-double.service.ts:397`. | With a session, everything W6 writes. Without, nothing.                                                                                                                                                                     | Upsert on `pointLedgerKeyFilter`, then `findOne`, then `assertSamePointLedgerEffect`. A code 11000 is rethrown with a session and read back without one (`:163`).                    | No     |
| W9  | `admin/member-merge/member-merge-record-movers.ts:1184`, write at `:309` | Raw `updateMany`                                 | A member merge moves this Bangkok month's Point rows from the closed account to the kept one (`questPointsMover`).              | Always. The merge opens `withTransaction` at `member-merge-write.ts:505`.                                                                                                                                          | Users, conversions, withdrawals, wallet adjustments, payout records, social rewards and others, through the other movers.                                                                                                   | Rows read in the transaction, written by `_id`, and the count of modified rows must equal the count read.                                                                            | No     |
| W10 | `tasks/legacy-reward-reconciliation.mongo.ts:194`                        | Raw `updateOne`                                  | `compareAndSet`: a script stamps legacy keys on rows of four collections by name, one of them `points`.                         | Never.                                                                                                                                                                                                             | Nothing.                                                                                                                                                                                                                    | The filter holds the expected old fields.                                                                                                                                            | No     |

Reachability, as far as grep shows (not a claim about production switches):

- W2: all four non-test callers of `addPointsToUser` pass a key: `ads/rewarded-ads.service.ts:551`, `tasks/tasks.service.ts:519`, `tasks/legacy-purchase-writer.ts:378`, `point/point.service.ts:4648`. No non-test code reaches W2.
- W4: its only non-test caller is `tasks/legacy-purchase-reversal.ts:155`, inside `reverseCompletedPurchaseConversion`. That function has no non-test caller (one comment in `point/referral-bonus-sweep.ts:123` names it).
- W9: `POST` merge answers `NotImplementedException` (`admin/member-merge/member-merge.controller.ts:102`). `runMemberMerge` has no non-test caller, and no non-test code supplies `moverModels`.
- W10: callers are `apps/api/scripts/reconcile-legacy-quest-rewards.ts` and `apps/api/scripts/backfill-legacy-quest-reward-tiers.ts` only.

### Totals, and how they differ from the earlier table

- 10 sites in `apps/api/src`. The earlier table at `/tmp/claude-501/out/money-writers.md` also has 10, and the checker's notes agree. I re-derived them and found the same 10.
- Always in a transaction: 5 (W3, W5, W6, W7, W9). Sometimes: 1 (W8). Never: 4 (W1, W2, W4, W10). Same split as before (5, 1, 4).
- In locked files: 4 (W1 to W4, all `point/point.service.ts`). Same as before.
- Differences, all small: the earlier table cites W9 at `:1184 via :290` and W10 at `:177`. Those are the start of the mover and the function. The write calls are at `:309` and `:194`. Line numbers of W8's caller moved from `:335` to `:336` because main moved.
- Not an error but a hazard: the earlier table and the founder's wording say the quest points are "applied by an outbox consumer". That is true for W6 and W7. W8 is also called outside that consumer (the rewarded-ad double), without a transaction.

### Files that reach the Point collection but only read

Calls are counted per file by the method name on the model. "Read" here means `find`, `findOne`, `findById`, `aggregate`, `distinct` or a count.

| File                                                                  | Read calls | Notes                                                                                                                                                         |
| --------------------------------------------------------------------- | ---------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ads/rewarded-ads-double.service.ts`                                  |          5 | Also passes the model to the read helper `currentQuestTaskAward` (`:372`) and on to W8 (`:397`). Named lint exception `@InjectModel(Point.name)` under #6403. |
| `quest-provisional-score/quest-provisional-score.service.ts`          |          5 | `find` 3, `findById` 2.                                                                                                                                       |
| `quest-provisional-score/quest-provisional-score.operator-runtime.ts` |          4 | Raw `collection('points')`: `:1742`, `:2081`, `:2499`, `:2691`.                                                                                               |
| `admin/dashboard/dashboard.service.ts`                                |          2 | `aggregate`, `distinct`.                                                                                                                                      |
| `admin/member-activity/member-activity.service.ts`                    |          2 | The model goes to a generic row finder (`:599`) and to `countDocuments` (`:694`).                                                                             |
| `quest-provisional-score/quest-provisional-score.point-refresh.ts`    |          1 |                                                                                                                                                               |
| `admin/gogopass/admin-gogopass.service.ts`                            |          1 |                                                                                                                                                               |
| `admin/member-merge/member-merge-preview.service.ts`                  |          1 |                                                                                                                                                               |
| `pdpa/pdpa-gather.service.ts`                                         |          1 |                                                                                                                                                               |
| `quest-task-engine/quest-task-state-inspector.service.ts`             |          1 |                                                                                                                                                               |

That is 10 files and 23 read calls. Six more files inject the model and make no call on it themselves: `auth/auth.service.ts`, `tasks/tasks.service.ts`, `point/tasksService.ts`, `quest-task-engine/quest-reconciliation.service.ts`, `quest-task-engine/account-registration.service.ts`, `quest-task-engine/quest-outbox-consumer.service.ts` (the last passes the model to W8's helper at `:336`).

Reads inside the writer files, not in the table above: `point/point.service.ts` has 16 (8 `aggregate`, 2 `find`, 6 `findOne` including the raw one at `:520`), `quest-task-progress.service.ts` 3, `ads/ad-double-reversal.ts` 3, `daily-checkin.service.ts` 1, and the legacy store 1. These stay on the model until their file moves.

## 3. The proposed port

This is a proposal, not code. It follows the house pattern in `knowledge/practice/data-access-pattern.md`: an abstract class (so Nest injects it by type), plain data types the services already use, a doc comment per method that states what it promises, writes that must be in a transaction taking a `TransactionToken` as a required argument, and reads that may run inside one taking it as an optional argument. This is how `FloatingWidgetPort.findSet` and `replaceWidgets` do it (`floating-widget/floating-widget.port.ts`).

On a duplicate key it follows the pattern page's rule of #6557 ("A duplicate key inside a run ends it"): inside a transaction the adapter throws, the token is poisoned with `duplicateIn(tx, e)`, and `run` rejects after one attempt with nothing committed. The port throws its own `PointKeyTakenError`, a subclass of the shared `DuplicateKeyError`, so a caller can tell a taken points key from any other duplicate. `insertOnce` follows the page's insert-if-absent rule: a row that already exists is not an error, in a run or out of one. An earlier version of this note proposed that `insertOnce` throw on "exists" inside a run. The layer owner refused that on #6557 and was right: it would abort the quest outbox transaction on every replay of an award already written.

The types below write `user_id` and `referral_id` as ObjectIds. That is an assumption about the data, not a fact: both are Mixed paths in the schema and a stored row may hold a string (M6, section 8). The contract suite pins that a string id never matches.

```ts
import type { Types } from "mongoose";
import type { TransactionToken } from "src/data-access/transaction.port";

/** A Point row as stored. Ids are ObjectIds; the adapter maps them if a store keeps them otherwise. */
export type StoredPoint = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  referral_id?: Types.ObjectId;
  conversion_id?: number;
  point: number; // whole points
  type: "add" | "remove";
  action: string;
  idempotency_key?: string; // legacy rows have none
  createdAt?: Date;
  updatedAt?: Date;
};

/** A row to add. Every live writer passes a key (see W2). */
export type NewPoint = Omit<
  StoredPoint,
  "_id" | "idempotency_key" | "createdAt" | "updatedAt"
> & {
  idempotency_key: string;
};

/** A unique fence refused a write inside a transaction. The transaction is already dead. */
export class PointKeyTakenError extends DuplicateKeyError {} // from data-access/duplicate-key.error.ts

export abstract class PointPort {
  /** The row holding this key, or null. With `tx`, the read runs in that transaction and sees its writes. */
  abstract findByKey(
    key: string,
    tx?: TransactionToken,
  ): Promise<StoredPoint | null>;

  /**
   * Inside `tx`: adds the row. A row the key fence refuses throws
   * `PointKeyTakenError` (the store has aborted the transaction; the caller
   * leaves `run`). Any other failure throws as it came, unchanged, so a
   * transient label survives.
   */
  abstract insert(row: NewPoint, tx: TransactionToken): Promise<StoredPoint>;

  /**
   * Adds the row unless the key is taken, and returns the row that holds the
   * key and whether this call wrote it. A row that already exists answers
   * `created: false`, in a transaction and out of one: the upsert matches it
   * and raises nothing. With `null` (no transaction) a lost race returns the
   * winner with `created: false`. With a token, a lost race that the store
   * refuses as a duplicate throws `PointKeyTakenError`.
   *
   * The token is required and may be `null`. A write never takes an optional
   * token: leaving it out inside a run would commit outside the transaction.
   */
  abstract insertOnce(
    row: NewPoint,
    tx: TransactionToken | null,
  ): Promise<{ row: StoredPoint; created: boolean }>;

  /** The member's rows whose key starts with `prefix`, for the quest award lookup of W8's file. */
  abstract findByKeyPrefix(
    prefix: string,
    userId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<StoredPoint[]>;
}
```

Method by method:

| Method                                 | Used by                                                                                                                     | Transaction                                                                | Query it sends on MongoDB                                                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `findByKey(key, tx?)`                  | W5 (in `tx`), W3 (in `tx`, and after it without), W6 and W7 read-back, W8 read-back, W1 and W4 winner read                  | Optional `tx`. The adapter adds `.session(mongoSessionOf(tx))` when given. | `findOne(pointLedgerKeyFilter(key))`, lean. This is W5's query today (`:453`). The other writers read with a bare `{ idempotency_key: key }` filter today (M2). |
| `insert(row, tx)`                      | W5, W3                                                                                                                      | Required `tx`.                                                             | `create([row], { session })`, with an array, as the `TransactionPort` doc requires (`data-access/transaction.port.ts`).                                         |
| `insertOnce(row, tx or null)`          | W1, W4, W6, W7, W8                                                                                                          | Required, may be `null`.                                                   | An upsert with `$setOnInsert` on the key, then a read of the row.                                                                                               |
| `findByKeyPrefix(prefix, userId, tx?)` | `currentQuestTaskAward` in `ads/ad-double-reversal.ts:73`, called by W8's file and `ads/rewarded-ads-double.service.ts:371` | Optional `tx`.                                                             | `find` on a key range (`$gte` prefix, `$lt` prefix plus the top character, `$type: 'string'`) and `user_id`.                                                    |

What the first Draft builds: `findByKey` and `insert` only. They are all the claim needs. The other two are shown so the shape is checked against the other writers now. They are built in the Draft that moves their first writer, so no method ships without a caller.

What stays out of the port:

- `assertSamePointLedgerEffect` and `pointLedgerKeyFilter` stay in `point/point-ledger-idempotency.ts`. The services call the first on the row the port returns. The adapter uses the second.
- Reads of balances and lists (`getPoint`, the leaderboards, the admin reads). See question 2.

## 4. Fit check

Each writer against the port above. "Fits" means the method does what the writer does today. "Blocked" means the method fits but something else stops the move. "Misfit" means no method fits.

| Writer                                          | Method                                                                                 | Verdict                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| W1 `point.service.ts:598`                       | `insertOnce` (`null`)                                                                  | Fits, with two query changes (the write and the winner read). See M2.                     |
| W2 `point.service.ts:658`                       | none                                                                                   | Misfit M1.                                                                                |
| W3 `point.service.ts:759`                       | `findByKey(tx)` then `insert(tx)`                                                      | Blocked. See M4.                                                                          |
| W4 `point.service.ts:1042`                      | `insertOnce` (`null`)                                                                  | Fits, with the two M2 changes.                                                            |
| W5 `daily-checkin.service.ts:462`               | `findByKey(tx)` then `insert(tx)`                                                      | Fits. It is the first Draft. One block on the other half of its transaction (question 5). |
| W6 `quest-task-progress.service.ts:2012`        | `insertOnce(tx)`, then `findByKey(tx)` for its read-back                               | Blocked. See M3.                                                                          |
| W7 `quest-task-progress.service.ts:2098`        | as W6                                                                                  | Blocked. See M3.                                                                          |
| W8 `ad-double-reversal.ts:153`                  | `insertOnce(tx or null)`, `findByKey(tx?)`, and `findByKeyPrefix` for its sibling read | Fits after the helper takes a port instead of a model. See M5.                            |
| W9 `member-merge-record-movers.ts:309`          | none                                                                                   | Misfit M6.                                                                                |
| W10 `legacy-reward-reconciliation.mongo.ts:194` | none                                                                                   | Misfit M7.                                                                                |

Findings, in order:

- **M1. W2 has no key.** It builds a document, finds a duplicate by (user, conversion, type, action), and calls `save()`. No unique index backs it, and the port requires a key. No non-test code reaches it (section 2). Proposal: delete the branch in the Draft that moves `point.service.ts`, so a call without a key is refused. That is an edit in a locked file, so it needs the founder (question 6). If it must stay, it needs a fifth method with a different dedupe rule, and the Postgres side would need a second uniqueness rule.
- **M2. Three query shapes for one idea.** W1 and W4 use `findOneAndUpdate` with a bare `{ idempotency_key: key }` filter. W6 and W7 use `updateOne` with the same bare filter, then `findOne`. W8 uses `updateOne` with `pointLedgerKeyFilter(key)`, then `findOne`. The house rule is "same queries, call for call". One `insertOnce` sends one shape, so two of the three groups change their query. The reads change too: the winner and read-back reads use the bare filter today (W1 at `:628`, W4 at `:1080`, W3 at `:736` and `:788`, W6 at `quest-task-progress.service.ts:2019` and W7 at `:2103`), and `findByKey` sends the shaped filter (an equality plus a `$type` test). So W1, W4, W6 and W7 each change two queries, the write and the read, and W3 changes its two reads. The comment in `point/point-ledger-idempotency.ts` says the bare filter is a full scan of the Point collection (MongoDB 8 explain) and the shaped filter uses the partial index. I have not run an explain. The Draft that moves W1 must prove, on a real replica set, that matching and the "created" answer are the same. Alternative: two adapter methods, which keeps every query and adds a method.
- **M3. The quest award transaction cannot take a token.** W6, W7 and W8-with-session write inside `QuestOutboxConsumerService.drainOne`, which opens the session itself (`:98`, `:113`). It hands a raw `ClientSession` to `applyOutboxInSession` and on through helpers, which write 7 other collections (the calls listed in the W6 row). A token is made only by `TransactionPort.run`, and `mongoSessionOf` refuses a token it did not make (`data-access/transaction.mongo.adapter.ts`). Nothing builds a token from an existing session. So these three writers move only when the whole consumer transaction moves onto `run`, with a port or a named exception for each of the other collections. That is a separate and larger piece of work than the Point port.
- **M4. W3's transaction also needs the raw session.** Its User lock (`assertAdminPointRecipientOpen`) and `adminActivity.appendRequired(..., session)` take a `ClientSession`. This is the same case as the floating widget, which keeps one named exception, `mongoSessionOf(tx)`, for `AdminActivityService` until #6402 (`scripts/lint-model-injection.mjs`, `EXCEPTIONS`). W3 also hand-opens its session (`:730`). Its duplicate handling catches code 11000 after the transaction (`:784`). That maps to `PointKeyTakenError`, so it fits once the other two blocks are solved.
- **M5. W8 passes the model around.** `reverseQuestTaskAdDouble` takes `pointModel: Pick<Model<Point>, 'find' | 'findOne' | 'updateOne'>` and an optional `session`. The callers are `quest-task-progress.service.ts:2075`, `quest-outbox-consumer.service.ts:336` and `ads/rewarded-ads-double.service.ts:397`. A port can replace the model in those signatures. The session option becomes `tx: TransactionToken | null`. Its catch of 11000 without a session (`:163`) becomes the `created: false` answer of `insertOnce`. With a session it already rethrows a real write error, which matches `PointKeyTakenError`; a row that already exists matches the upsert and raises nothing, as today.
- **M6. W9 moves rows by a raw handle and by two stored forms.** It reads rows by both stored forms of `user_id` (`memberMergeStoredForms`: an ObjectId and a 24-character hex string), then updates them by `_id` and checks the modified count. `Point.user_id` and `Point.referral_id` are Mixed paths today (`audit/mixed-object-id-paths.ts:254`, `:261`), so MongoDB never casts a string id there. A port typed with `Types.ObjectId` cannot express "rows whose owner is stored as a string". Leave W9 out. It is not wired to a route.
- **M7. W10 is generic.** It stamps arbitrary fields on four collections chosen by name. It has no meaning as a Point method. Leave it as a script. Scripts have their own inventory (`docs/migration/script-inventory.md`); this note does not decide how scripts move.
- **Coverage.** The four-method port covers W1, W3, W4, W5, W6, W7, W8: 7 of 10. W2, W9 and W10 are the misfits. If W2 is deleted, the port covers every writer that a live route can reach.

## 5. Open questions

Each answer is one line and has a status.

1. **Where does the port file live?** Recommend `point/point.port.ts` with `point/point.mongo.adapter.ts`, beside the schema, as every other port sits in its owning module; it touches a founder-locked path with new files only. Needs the layer owner (#6557), because `data-access/` is the other candidate and avoids the lock.
2. **Are reads (balance) on the same port in the first Draft?** No: the claim needs `findByKey` and `insert`, a balance method would have no caller, and `getPoint` is in a locked file. Decided here.
3. **How is the duplicate claim reported?** To a member it stays `200` with `replayed: true`, as `claim` does today (`:319` onward), pinned by `daily-checkin-claim.mongo.spec.ts`. Decided here.
4. **How does the port report a duplicate key in general?** `insert` throws `PointKeyTakenError` (a `DuplicateKeyError`) inside a transaction, as the pattern page's #6557 rule requires. `insertOnce` answers `created: false` for a row that already exists, in a run and out of one, and throws only when the store itself refuses the write as a duplicate inside a run (the lost race). Decided by the layer owner on #6557 (16 Nov 2026). For the Postgres adapter: `INSERT ... ON CONFLICT DO NOTHING` makes a lost race wait and then answer `created: false` with no error, and the read that returns the row sees the winner only at READ COMMITTED, so the contract's lost-race case accepts either outcome and pins which per adapter.
5. **How does the check-in half of the claim reach the token?** Choose one. Option A: one named exception `mongoSessionOf(tx)` in `daily-checkin.service.ts`, as the floating widget did, and the check-in model stays injected. Option B: a `DailyCheckinPort` in the same Draft, which the #6541 branch built (a second port, a second contract suite). Recommend A: smaller, and Option B is its own Draft. Needs the founder, because it decides what "one writer" includes.
6. **What happens to W2?** Delete the no-key branch when `point.service.ts` moves. Needs the founder (locked file).
7. **Does `insertOnce` take an optional `tx`?** No. It takes a required token that may be `null`: `insertOnce(row, tx: TransactionToken | null)`. W8 is one helper called both with and without a session today, so one method serves both modes, but an optional token on a write would let a call inside a run leave the transaction with no type error. Reads keep `tx?`. Decided by the layer owner on #6557 (16 Nov 2026).
8. **Does the claim keep its read-then-create (`findByKey` then `insert`) or use `insertOnce`?** Keep it: it is the exact query sequence of main, and an upsert inside a transaction has a different conflict behaviour that nobody has measured. Decided here.
9. **Does the Postgres side need integer amounts?** Yes, in the sense that `docs/migration/money-rule.md` says it in rule 2: "Points are whole numbers." (That page is itself a draft waiting for the founder's signature.) It says nothing more for points (no scale, no ceiling), and it applies its decimal and minor-unit rules to currencies. The port types `point` as `number` and the Postgres adapter would store whole numbers. The schema does not enforce it: `Point.point` is a plain `number` (`point/schemas/point.schema.ts`), and `addPointsToUser` has no integer check, while `removePointsFromUser` (`:1026`) does. Whether every stored row is whole is not known (section 8). Decided here for the types; the data check is open.
10. **Ids as strings or ObjectIds?** ObjectIds, as the permit port does, and never a string, because the id paths are Mixed and MongoDB would not cast a string (`audit/mixed-object-id-paths.ts`). The fake store lesson applies (`docs/agents/lessons/testing/2026-11-15-a-fake-store-must-not-cast-and-must-run-the-port-contract.md`). Decided here.
11. **Does the first Draft list `daily-checkin` on the lint list?** Not until its other model injections are gone or named. Today the service injects `DailyCheckin`, `Point` and `User`, and the member-data service injects `DailyCheckin` (`daily-checkin-member-data.service.ts:42`). Listing it needs 4 named exceptions under option A (`DailyCheckin` twice, `User`, `mongoSessionOf`) and a ticket. Needs the layer owner (#6557).

## 6. The first Draft PR

Scope: the daily check-in claim writes its Point row through `PointPort`, inside a transaction opened with `TransactionPort.run`. One writer (W5). The Point port exists with two methods. Nothing else moves.

It is a money Part (D5 in the data-access pattern): a Draft, a fresh review, never automerged, merged by its owner after a passing review and a green `CI / CI gate` on a head that includes main. Its body starts `Part of #6558`.

### Files

Add (all new files in `point/` are on a founder-locked glob):

- `apps/api/src/point/point.port.ts`: `PointPort`, `StoredPoint`, `NewPoint`, `PointKeyTakenError`, with `findByKey` and `insert`. About 70 lines.
- `apps/api/src/point/point.mongo.adapter.ts`: `MongoPointAdapter` and `POINT_PORT_PROVIDER`. About 70 lines.
- `apps/api/src/point/point.port.contract.ts`: `describePointPortContract`. About 220 lines.
- `apps/api/src/point/point.port.contract.mongo.spec.ts`: the contract on a real replica set, with `createIndexes()` so `uniq_point_idempotency_key` is the server's own. About 170 lines.

Change:

- `apps/api/src/daily-checkin/daily-checkin.service.ts` (761 lines today): drop `@InjectModel(Point.name)` (`:231`), inject `PointPort` and `TransactionPort`, replace `startSession` and `withTransaction` (`:305`, `:307`) with `run`, and rewrite `writeLedger` (`:435` to `:464`). About 60 lines changed.
- `apps/api/src/daily-checkin/daily-checkin.module.ts` (44 lines): add `POINT_PORT_PROVIDER` and `TRANSACTION_PORT_PROVIDER`. The `Point` schema stays registered for the adapter. About 8 lines.
- `apps/api/src/daily-checkin/daily-checkin.service.spec.ts` (1,005 lines) and `daily-checkin/testing/daily-checkin-mongo-harness.ts`: wrap the model stand-ins in the real adapters, with no expectation changed. About 40 lines.
- `scripts/lint-model-injection.mjs` and its test, only if question 11 is answered yes. About 20 lines.

Regenerated, not written by hand: `docs/migration/call-sites.rows.jsonl` and `stage-1-modules.rows.jsonl` (with `call-sites.totals.json`, `call-sites.md`, `stage-1-modules.totals.json` and `stage-1-modules.md` by `--totals` only), the shard files under `docs/migration/tx-sites/` (with `tx-sites.json` and `tx-sites.md` by `--totals` only), and `mongo-feature-inventory.json` if the scan moves a row.

Estimate, not measured: about 660 hand-written lines (535 new, 128 changed, from my line estimates above), plus the generated files. For scale only, the nearest existing precedents are `floating-widget` (port 46, adapter 65, contract 202, real-MongoDB spec 257 lines) and `ads` (port 155, adapter 184, contract 549, real-MongoDB spec 182, fake spec 61 lines), counted with `wc -l`.

### Tests

1. The contract suite (`point.port.contract.ts`), run first against a stub adapter whose methods all throw, with the red output kept, as the order of a Part says. It pins:
   - `findByKey` answers null for a missing key, and sees a write made in the same `tx`;
   - `insert` writes, and a second row with the same key throws `PointKeyTakenError` and not an adapter error;
   - an error thrown after `insert` inside one `run` leaves no row (the rollback case; the #6541 branch added exactly this test because no existing test saw a real write followed by an error);
   - an error labelled transient passes through unchanged and the whole function runs again;
   - an id given as a string never matches (Mixed path);
   - every method against a broken port throws, and never answers null, empty or duplicate.
2. The same contract on a real replica set (`npm run test:mongo -w gogocash-api`), plus one test that pins the collection name `points` and the index names.
3. The existing `daily-checkin/daily-checkin-claim.mongo.spec.ts` (644 lines, 16 `it` blocks), unchanged and green. It holds the 200 parallel claims for one member and day (`PARALLEL = 200`, `:54`, test at `:87`), 200 different members (`:118`), and the Day-7 claim (`:160`). This is the proof that the write did not change behaviour. `daily-checkin-indexes.mongo.spec.ts` stays green too.
4. The unit specs of the folder, with stand-ins wrapped in the real adapter.

### Generated lists and lint

- `npm run audit:call-sites -w gogocash-api`, then `npm run audit:transaction-inventory -w gogocash-api`, and `npm run audit:mongo-feature-inventory -w gogocash-api`. Regenerate again after any merge of main.
- `DailyCheckinService.claim` must stay a row in `docs/migration/tx-sites/daily-checkin/daily-checkin.service.ts.json`, now a wrapper-caller via `run` (lesson `docs/agents/lessons/api/2026-11-15-a-service-on-the-transaction-port-must-stay-in-tx-sites.md`). Today it is an opening row naming `checkinModel`.
- `MODULES_BEHIND_THE_LAYER` in `scripts/lint-model-injection.mjs` today lists 6 modules: `countries`, `app-chrome`, `home-layout`, `app-open-popup`, `floating-widget`, `ads`. `daily-checkin` is not on it. Add it only with question 11 answered. The Point model reference in `ads/rewarded-ads-double.service.ts` stays as the existing #6403 exception.

### Out of scope

W1 to W4 (locked `point.service.ts`), W6 to W8, W9, W10, every read, any balance method, `insertOnce`, `findByKeyPrefix`, a `DailyCheckinPort`, and the Postgres adapter.

### Pass conditions a reviewer checks

1. `git grep "InjectModel(Point.name)" apps/api/src/daily-checkin` finds nothing outside tests.
2. Every adapter query equals the query main sent for W5, call for call: the key read is `findOne(pointLedgerKeyFilter(key))`, lean, in the session; the write is `create([effect], { session })`.
3. The contract was red on the throwing stub for behaviour reasons, and green on the real adapter.
4. `daily-checkin-claim.mongo.spec.ts` and `daily-checkin-indexes.mongo.spec.ts` have no diff and pass on a real replica set.
5. The rollback test fails if the Point insert is moved outside the session (a mutant), and passes otherwise.
6. `git diff origin/main -- apps/api/src/point/point.service.ts apps/api/src/point/point-ledger-idempotency.ts` is empty.
7. The generated lists are regenerated on the exact head, and a spec comparing them with a fresh scan is green.
8. `lint:ci`, `typecheck` and `knip` for `gogocash-api` pass, and the founder-lock check is run from current `origin/main`, as the pattern page says.

## 7. The second Draft: a wallet-adjustment port (cash, not points)

This is cash. The WalletAdjustment collection is one of the rows cash is made of. The single writing helper is `commitWalletAdjustmentWithOutcome` (`admin/wallets/wallet-adjustment-command.ts:182`). It writes with `deps.walletAdjustmentModel.create([...])` at `:300`, inside its own `session.withTransaction` (`:193`, `:196`), together with a User lock and a payout record. It has two direct callers, `admin/rewards/reward-list.service.ts:560` and `admin/rewards/scheduled-reward-payout.service.ts:312`, and two that reach it through `commitWalletAdjustment` (`wallet-adjustment-command.ts:365`, which calls it at `:369`): `admin/wallets/wallets.service.ts:646` and `withdraw/withdraw.service.ts:8083`. All are on founder-locked paths (`admin/wallets/**`, `admin/rewards/**`, `**/withdraw/**`).

The collection has more than one writing site, so "one site" is true only of that helper. I counted 5 sites: `wallet-adjustment-command.ts:300`; `withdraw/partner-reversal-line.ts:552` (with a session) and `:556` (without); and two raw writes in the member merge (`admin/member-merge/member-merge-record-movers.ts:757`, through the shared `moveOwnerField` write at `:309`, and `:889`). The partner-reversal line is also written by `point/referral-bonus-clawback.ts:901` and `:1003`, which is a referral bonus clawback, so cash. The same checks as section 4 apply, and the first one to run is the partner-reversal writer, which already has a typed store (`ReversalLineStore`, `withdraw/partner-reversal-line.ts:106`).

## 8. What could not be verified from code

- Which unique indexes exist in production. `uniq_point_idempotency_key` is declared in `point/schemas/point.schema.ts` and built by `createIndexes` in tests. Whether production has it is not shown by code. The schema declares `@Schema({ timestamps: true })` with no `autoIndex` option; the connection's setting was not read, and no deployed database was checked.
- Whether any Point row has a non-whole `point` value, or a `user_id` or `referral_id` stored as a string. The schema and `addPointsToUser` do not prevent it.
- Whether W1 and W4's bare key filter is a full scan today. The comment in `point/point-ledger-idempotency.ts` says so; I ran no explain.
- Whether `loadState` and the other reads in the claim behave the same through a token. The claim's reads of `daily_checkins` stay on the model in the first Draft, so nothing changes there.
- Which switches are on in production: the outbox consumer (W6, W7), the rewarded-ad double (W8), the merge late sweep. Reachability above is from grep only.
- Writers that only exist at run time outside the repository (a database tool, a one-off shell command). Section 2 covers the repository: `apps/api/src`, `apps/api/scripts`, `scripts/`, the other apps and `packages/`.
- Callers that reach the collection by a dynamic name. The scan matches the receiver text and the `Model<Point>` type, so a model fetched through a service or `connection.model('Point')` would not show. I searched for `connection.model` and `getModelToken(Point` forms and found none in non-test code.
- The exact line count of the first Draft. Section 6 is an estimate from precedent files.
- `acceptExistingAdminPointGrant` (W3's replay branch) was not read, so whether W3 needs a hydrated document rather than a plain row is open.

### Commands behind the counts

All run in `apps/api/src` of the worktree, with `-v '\.spec\.ts'` and `-v '/testing/'` to drop tests.

- Files that inject: `grep -rlE '@InjectModel\(Point\.name\)' --include='*.ts' .` gives 18.
- Files that reach the collection: `grep -rlE 'InjectModel\(Point\.name\)|Model<Point|collection(<[A-Za-z]+>)?\(.points.\)|points: \{ readonly collection' --include='*.ts' .` gives 22.
- Write calls on the model: a multi-line `perl -0777` match of `pointModel\s*\n?\s*\.(create|updateOne|updateMany|findOneAndUpdate|insertMany|bulkWrite|deleteOne|deleteMany|findByIdAndUpdate|replaceOne|findOneAndReplace|findOneAndDelete)\(` per file gives `ads/ad-double-reversal.ts` 1, `point/point.service.ts` 3, `quest-task-progress.service.ts` 2, `daily-checkin.service.ts` 1; plus `.save()` at `point.service.ts:658`.
- Read calls per file: the same `perl` match with every method name, then each hit read.
- Transaction openers: `grep -n "startSession\|withTransaction"` on the five files above.
