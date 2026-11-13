---
name: gogocash-money-write
description: >
  Write money safely in the GoGoCash API: wallets, points, rewards,
  withdrawals, payouts, referral bonuses and member merges. Use before adding
  or changing code that credits, debits, reserves, schedules or moves a
  member's money or points; an idempotency key or effect hash; a per-member
  lock (withdraw_lock_seq, quest_task_award_lock_seq, NOT_MERGED); a merged,
  closed, disabled or frozen refusal; a Mongo transaction on a money path;
  or a real-Mongo spec (*.mongo.spec.ts, *.mongo.integration.spec.ts, or an
  apps/api/test/*.e2e-spec.ts that reads MONGO_URI or QA_LOCAL_MONGO_URI).
  Also how to run those specs on a real replica set with
  `npm run test:mongo -w gogocash-api`.
---

# Money writes: replay, lock, refuse, cut, prove on real Mongo

The money invariants are the founder's: "Decided invariants" and "Money
principles" in [gogocash-founder-decisions](../gogocash-founder-decisions/SKILL.md).
This skill is how the code keeps them. Admin routes:
`gogocash-admin-api-endpoint`. Money PRs open as a Draft (`gogocash-ship-pr`).

## 1. Replay a spent key, then lock the member row, inside the transaction

```ts
await session.withTransaction(async () => {
  answer = undefined; // reset what the last attempt captured (section 5)
  // A spent key answers before every refusal, merged included (#5384).
  const spent = await recordModel
    .findOne({ user_id: memberId, idempotency_key: key })
    .session(session)
    .lean();
  if (spent) {
    if (spent.idempotency_effect_hash !== effectHash) throw keyConflict(); // 409
    answer = spent; // the replay
    return;
  }
  const member = await userModel
    .findOneAndUpdate(
      { _id: memberId, ...NOT_MERGED },
      { $inc: { withdraw_lock_seq: 1 } }, // quest awards: quest_task_award_lock_seq
      { returnDocument: 'after', session, projection: MEMBER_CREDIT_STATE_PROJECTION },
    )
    .lean();
  if (!member) {
    await refuseIfMerged(userModel, memberId, session); // 409 when merged
    throw new BadRequestException('That member does not exist.'); // the site's own answer
  }
  // Section 2's refusals on the locked row, then the write.
});
```

- Helpers: `src/user/merged-account-lock.ts` (`NOT_MERGED`, `refuseIfMerged`)
  and `src/admin/wallets/frozen-wallet-refusal.ts` (the projection, the checks
  and the refusals).
- Find the lock sites with a grep, not from a list: lists in skills and code
  comments go stale (the one in `merged-account-lock.ts` lags too).
  `rg -n 'NOT_MERGED|withdraw_lock_seq|quest_task_award_lock_seq' apps/api/src -g '!*.spec.ts'`.
  A new writer takes the same lock.
- A read is not a lock. A lean read in the transaction never conflicts with an
  open merge, so it commits around it onto the closed account (#5199 round 3,
  probe E). The `$inc` on the row (which freeze, deletion and merge also
  write) is what makes two writers meet.
- The replay read above keys on the member the request names
  (`{ user_id, idempotency_key }`). Merge slice B2 moves that member's
  records to the kept account (the `move:B2` rows of
  `member-merge-collection-inventory.ts`, `walletadjustments` and
  `withdraws` among them). After it, a key spent on the closed account
  lives on the kept one, the read misses it, and the lock refuses the retry
  as merged: the 409 then invites a second grant to the kept account.
  Merges answer 501 until `MEMBER_MERGE_MOVERS` covers every move, so this
  cannot happen yet. When the lock misses on a merged account, look the key
  up on the account it was merged into (`merged_into_user_id`) and replay
  it there before the 409 (noted on #5384, whose fix uses the same
  per-member read).
- Writers outside the lock (#5199, #5196): conversion ingest, check-ins,
  referral bonus points, `adminAddRewardConversionForQuest`. Do not add to
  them. If you touch one, take the lock or forward through the pointer.

## 2. The order: replay, then merged or missing, closed, disabled, frozen

1. A spent key replays first (section 3), before every refusal below, merged
   included. A paid retry must never hear "nothing was changed": the admin
   would pay the member again.
   - The points grant (`PointService`) and `createConversionReward` read the
     key first. Copy them.
   - #3504's reward list replays first only through `planRow`, a lean read
     before the transaction. Inside the transaction, `keepPayout` and the
     row paid now (through `commitWalletAdjustment`) lock and refuse merged
     before they read the key again: #5384's order. Copy the read before
     the transaction, not the order inside it. A merge that lands between
     the two reads still gets the merged 409.
   - `commitWalletAdjustment` (the reward record path, and "Add extra
     cashback") still locks, and refuses merged, before it reads the key.
     So a reward that paid, whose answer was lost, and whose member was then
     merged, gets 409 "so nothing was changed. Use the account it was merged
     into" on its retry, which invites a second grant to the kept account.
     #5384 tracks the fix. Do not copy that order.
2. The lock matched nothing. Merged: 409 `MEMBER_ACCOUNT_MERGED`, thrown by
   `mergedAccountRefusal()`. Otherwise missing: the site's existing 400 or 404.
3. Closed (`isAccountClosed`: anonymized or deletion scheduled): 403
   `MEMBER_ACCOUNT_CLOSED`, on admin credits only. Withdrawals never call
   `isAccountClosed`, and an admin take-back (a debit through
   `commitWalletAdjustment`) is not refused as closed. The reward contract's
   `adminV2RewardAccountClosed` also counts the merge pointer.
4. Disabled (`isAccountDisabled`: `disabled === true`): 403
   `MEMBER_ACCOUNT_DISABLED`. It comes after closed, because anonymizing also
   sets `disabled`. The points grant has it (#5325, founder R136): a member
   who cannot sign in would have stranded points.
5. Frozen: refused on money paid out and on admin credits. An admin
   take-back still goes through.
   - Money out: the member's withdrawal requests (`create`, the MiniPay
     manual request, the bank transfer), the signature reservation and its
     expired-reservation reconcile, and the payout approval and mark-paid
     (`PATCH /withdraw/:id/approve` and `/withdraw/:id/mark-paid`) lock the
     member through `WithdrawService.runSerializedWithdraw`
     (`withdraw/withdraw.service.ts`). Its lock filter is
     `{ _id, wallet_frozen: { $ne: true }, ...NOT_MERGED }`, so a frozen
     wallet gets 403 "Your wallet is frozen. Contact support before
     withdrawing." (no code) and nothing is reserved or paid.
   - That lock refuses a merged account (409) and a frozen wallet (403)
     before `work` runs. So the three requests that take an
     `Idempotency-Key` (`create`, `createManualWithdrawRequest`,
     `createBankTransfer`) read it twice (#5440): `findSpentWithdrawCommand`
     replays a spent key before their first `runSerializedWithdraw` call
     (the expired-reservation reconcile makes one too), on the member or
     along its merge chain, and the read inside `work` still decides
     (section 3). `create` answers only a finished command that early: one
     still recording on chain goes on to the lock, because finishing it
     sends a chain transaction signed with the server's key. A new keyed
     writer that pays money out copies them: it takes that lock, frozen
     refusal included, and reads its key both times. Never build a lock
     beside it. The signature reservation (`getSign`) keeps its frozen
     refusal before its replay on purpose: its replay hands out a spendable
     payout signature.
   - The classic approval (`PATCH /admin/update-request-withdraw`,
     `AdminService.updateRequestWithdraw`) is the exception. It locks with
     its own filter, `{ _id, wallet_frozen: { $ne: true }, ...NOT_MERGED }`
     (`NOT_MERGED` since #5441). When that lock matches nothing, it answers
     a merged account first, through `refuseIfMerged`, and its frozen 403
     says "This wallet is frozen. Unfreeze it before approving a payout."
     So a grep for
     `runSerializedWithdraw(` misses it: find every money-out site with
     section 1's grep (`withdraw_lock_seq`).
   - Admin credits (`isWalletFrozen`, `frozen-wallet-refusal.ts`): 403
     `MEMBER_WALLET_FROZEN`. An admin take-back (a debit through
     `commitWalletAdjustment`) still goes through on a frozen wallet.

Which credits refuse closed, disabled and frozen is the founder's, and it is
decided:
- Every admin credit refuses all three (founder decision, 3 Nov 2026,
  #5376): the points grant, Create Reward (single and list) and "Add extra
  cashback", with the points grant's codes (`MEMBER_ACCOUNT_CLOSED`,
  `MEMBER_WALLET_FROZEN`, `MEMBER_ACCOUNT_DISABLED`); a list row answers
  `not_given` with its row code instead. #5376 tracks the writers that do not
  refuse all three yet. Read the writer's code, not this skill, for what has
  shipped, and follow the decision in new code.
- Quest rank prizes are outside that decision, and refuse none of the three
  today (the frozen check waits on founder batch question 5): refusing one
  would drop a prize the member earned. Holding or refusing them is a
  separate founder call: ask (`gogocash-founder-decisions`).
- Any other writer (a debit, a new kind of credit): ask before you add a
  refusal. A new path that pays money out is not that case: it takes
  `runSerializedWithdraw`'s lock (item 5), which already refuses a merged
  account and a frozen wallet, and a keyed one replays its key before that
  lock (item 5).

- All four codes are in `FEATURE_ERROR_CODES`. The closed, disabled and
  frozen checks and refusals live in `frozen-wallet-refusal.ts` (project
  `MEMBER_CREDIT_STATE_PROJECTION` so `disabled` is read); the merged one in
  `merged-account-lock.ts`. Every refusal writes nothing, and any stored
  pointer (`''`, `0`, `{}` included) reads as merged.
- Pin the order with a member both closed and frozen (#5197 round 2 L1), on
  the points grant one both closed and disabled, and a paid key replayed for
  a member who is merged, closed or frozen since (#5137 LOW-1, #5384).

## 3. Idempotency key and stored effect hash

The stored answer and its hash: `commitWalletAdjustment`
(`admin/wallets/wallet-adjustment-command.ts`). The order of its checks: not
that one (section 2).
- One key per intent, resent on every retry (a new key after Cancel then Apply
  let a month run twice, #5191). Unique per member (`walletadjustments`:
  `{ user_id: 1, idempotency_key: 1 }`).
- The read that decides the write is inside the transaction (#5197 round 3
  L2): `withTransaction` reads it again on each attempt, and a request that
  spent the key meanwhile also bumped the lock, so this attempt conflicts,
  runs again, and replays. A read before the transaction (`planRow`) only
  answers early; the write reads the key again inside.
- Same key and hash: replay the stored answer. Same key, other hash: 409.
  Any 409 on a keyed money write is final for that key: the client shows the
  message and never sends a new key for the same intent.
- On a retry, the client keeps the key on a 401, a 404, any 409 and a 403
  without a code: those can answer before the server reads the key, so they
  prove nothing about the first send. It releases the key on a 400, a 422
  and a coded 403 (closed, frozen) (`rewardKeyReleased`,
  `apps/admin/src/lib/rewardGrantCommand.ts`, #5358). That is safe only
  while every keyed route keeps a rule, which no code enforces: body
  validation (a DTO's 400 or 422) may answer before the key read, because
  it refuses the same body the first send carried; any refusal that depends
  on stored state (a balance, a cap counted over committed rows, the
  member's state) comes after the replay, and a coded 403 only there. A
  state-dependent 400 before the replay releases the key of a send that
  paid.
- Of the key codes, only `IDEMPOTENCY_KEY_ALREADY_SETTLED` reaches a client.
  `SanitisedExceptionFilter` strips the rest (the withdraw path's
  `IDEMPOTENCY_KEY_EFFECT_MISMATCH`, `REWARD_KEY_ALREADY_GRANTED_AS_RECORD`),
  so the client gets the message only. To branch on one, add it to
  `FEATURE_ERROR_CODES` and to `PINNED_FEATURE_ERROR_CODES`
  (`common/sanitised-exception.filter.spec.ts`, which also fails a listed code
  nothing throws) in the same PR, with a spec through the filter; a mock never
  sends a code the server strips.
- The hash binds the key to the effect the route decides on, and to nothing
  the server mints or a later step sets. Which fields are in the effect is
  decided per route and pinned by a spec: text kept only for the audit may
  stay out. The quest rank prize keeps its `reason` out on purpose (#4368,
  #5345: a retry answers the first credit and keeps the first reason).
- `walletAdjustmentEffectHash` hashes `JSON.stringify` of a canonical object:
  amount, currency, reason and type; with a reward kind, also `reward_kind`
  and `reference`; with a compensated order, also its three order fields;
  for a reward list row, also `pay_at`, between `currency` and `reason`
  (#5381). Copy the key order from that function, never from a list: an old
  record whose string changes misses its retries (409).
- The admin computes the same string only for the wallet adjustments it
  stores (`apps/admin/src/lib/walletAdjustmentCommandStorage.ts`, the member
  wallet panel). Change that twin, byte for byte, only when you change what
  that panel sends. The list's `pay_at` is hashed on the server only, so the
  twin has no `pay_at` (#5381). A request to an existing route that sends no
  new field keeps its old hash.
- #3504's reward list adds only `pay_at` to the effect, for a row paid now
  and a later payout alike: the instant in UTC milliseconds
  (`adminV2RewardPayAtMs`), or null when the row sent none, never the text.
  The same instant written with another offset is the same `pay_at`
  (`packages/contracts/src/admin-v2-rewards.ts`). `scheduled_id` (minted by
  the server), the payout's stored `pay_at` date and `late` (set when the
  payout runs) are stored on the record and never hashed; the effect's
  `pay_at` milliseconds are (#5197 round 2 L5, #5391). So the same list sent
  again replays, even after its `pay_at` has passed. A
  later payout has no wallet adjustment until it pays, so its effect is kept
  on the scheduled payout under the same key.

## 4. Amounts: minor units, cut, per currency

- Integer minor units per currency. Cut toward zero, never round:
  `cutMoneyToMinor` and `cutMoney2`, or `cutMoneyToMicro` for USD and token
  micro-unit lanes (`@gogocash/contracts`).
- In an aggregation (`withdraw/cut-money.ts`): `cutMoney2Expression` cuts
  one line to 2 decimals. For a total, cut each line to whole satang with
  `cutMoneyToMinorExpression`, `$sum` those, and divide by 100 once, at the
  end, as the dashboard share read (`dashboard.service.ts`) and
  `rewards-summary.ts` do. A `$sum` of
  `cutMoney2Expression` lines adds 2-decimal doubles, which can carry binary
  dust into the total.
- The Mongo twin still scales with a binary multiply, so it agrees with the
  JS cut, which works on the amount's digits since #5352, only while one line
  is below about 68 million. A value that can be larger is cut in JS.
- `toMinorUnits` and `toSatang` round. Use them only on a value already
  checked to 2 decimals. Parse admin input from the string with integer
  arithmetic, as `adminV2RewardAmountMinor` does, and refuse a third decimal
  (#5197 round 3 L3: 10,000.005 THB passed a 10,000.00 cap).
- Never add across currencies: `sumByCurrency`, one total and one cap per
  currency (10,000.00 THB and 300.00 USD are two caps). No `toFixed`,
  `parseFloat` or `Math.round` on money; pin the float guard (`1.13 -> 113`,
  #5296). `lint:money-arithmetic` ratchets raw `.reduce` sums in
  `apps/api/src` and `apps/admin/src`, but skips any path with a `withdraw`
  or `rewards` folder, and any folder or file name containing `referral` or
  `auto-pick` (`isProtectedPath`): there only review and your specs catch a
  float sum.

## 5. Transactions and retries

- `session.withTransaction(fn)` re-runs all of `fn` on a
  TransientTransactionError (a WriteConflict on the lock), with backoff, for
  up to 120 s (the driver's limit, or `timeoutMS`). A held merge made one
  writer retry about 17 times in 1.5 s (#5199 P1).
- So `fn` resets what it captured at the top of each attempt (see
  `commitWalletAdjustment`) and does nothing outside the session: no HTTP call,
  no analytics, no write without `session`. Side effects run after the commit.
- A Nest exception thrown in `fn` aborts at once, unretried: that is how a
  refusal aborts. Audit with `appendRequired(input, session)`. Keep `fn` short.

## 6. Lean reads for pointers and flags

Mongoose drops a value it cannot cast, so a hydrated document reads a
malformed `merged_into_user_id` (`''`, `'not-an-id'`, `0`, `{}`) as absent:
"not merged", fail open. Read pointers and money flags lean with a projection,
as `refuseIfMerged` does. Plain-object fakes cannot see this; a real-Mongo
spec with the real schema can (#5196 L4, #5199 round 2 F2).

## 7. Refusals reserve nothing

Refuse inside the transaction, before the first write. The abort leaves no
record, reservation, lock bump or activity row, and the key stays free for the
corrected request (member merge rule 3). Caps count committed rows only.
Report `failed` only for a definite abort, and retry it under the same key
(#5197 L5).

## 8. An in-flight repeat answers 503, not 4xx

A repeat of a key whose first write is still running answers 503 with
`Retry-After` and writes nothing (`MemberMergeRetryLaterException`). A 4xx
says "refused": the client stops, or mints a new key and pays twice. 4xx is
for a final refusal; the 201 replay follows the commit. (Spend import's 409
`IN_FLIGHT` is older; the app maps that code to "wait, then try again".)

## 9. Review lenses

The fresh-context review is the rule (`gogocash-ship-pr`). Recommended, not a
recorded rule: for a money PR, give it two lenses, or run two reviews when the
diff is large: money and concurrency (locks, keys, races, units, currency) and
auth (who may call it, scope, what the answer leaks). Both start with live
regression: for a member the change never touches, the same status, message,
ledger and queries as main. Show it. List every writer
of the same money in the PR from a grep, not only the one you changed (#5199
round 2 found the quest rank prize). Probe races on real Mongo: one key twice
at once, a write against a held lock, a refusal that leaves nothing.

## 10. Real-Mongo specs

Three families in apps/api, in two jest set-ups, each gated on a variable:

```ts
// src/**/*.mongo.spec.ts, run by `npm test` (the reward list, later
// payouts, frozen wallets, the money cut, the rewards summary, the
// dashboard share)
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// src/**/*.mongo.integration.spec.ts, run by `npm test`
const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

// test/*.e2e-spec.ts, run by `npm run test:e2e` (test/jest-e2e.json):
// withdraw-balance (the checkWithdraw aggregation, and the race of two
// bank transfers) reads QA_LOCAL_MONGO_URI; conversion-payout-parity,
// referral-cap-overpayment-audit and stuck-reservation-clear read MONGO_URI
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;
```

- `optionalLocalMongoUri` (`src/test-support/local-mongo-uri.ts`) accepts a
  loopback `mongodb://` URI only; `docs/E2E_QA_PLAN.md` §7.10 has the
  convention. Most e2e specs gate on a bare `MONGO_URI`, the API's own
  database variable, and take any server it names. Never run them by hand
  while your shell's `MONGO_URI` names a real database: use the runner,
  which sets it to its own server.
- `npm test` never runs a spec under `test/`, so a green `npm test` says
  nothing about the e2e family.
- A random database name per run, `dropDatabase()` in `afterAll`, real
  schemas and services. After `createCollection`, `await
  Promise.all(models.map((m) => m.init()))`, or background index builds flake
  as WriteConflict 112 "catalog changes" (#5199 L3).
- CI sets none of the three variables, so every family skips there. Run the
  specs your change touches with the runner, also under `TZ=UTC`, and paste
  its output into the PR body.

```bash
npm run test:mongo -w gogocash-api        # every spec of the three families it can run
npm run test:mongo -w gogocash-api -- src/admin/rewards/reward-list.mongo.spec.ts test/withdraw-balance.e2e-spec.ts
```

- It sets `MONGO_TEST_URI`, `QA_LOCAL_MONGO_URI` and `MONGO_URI` to its
  replica set (over your shell's), and `MONGO_REPLICA_SET=1`. It also sets
  `MISSING_ORDERS_NATIVE_MONGO_URI` to a database of its own there
  (`missing_orders_native`), over yours: the two missing-orders specs drop
  the database that variable names in `afterAll`, with no loopback check.
- It takes spec paths only, relative to apps/api. A `.spec.ts` file under
  `src` runs with `npm test`, and a `.e2e-spec.ts` file under `test` with
  `npm run test:e2e`, each by path, against the same server. A path that is
  not such a file (a typo, a folder, another checkout's spec) is refused
  before anything starts.
- With no paths, it runs every spec of the three families that reads one of
  the three variables, and names the ones it leaves out. Those include the
  missing-orders specs. Named, they run on its server: the migration spec
  passes, and the CLI spec fails because it expects MongoDB 8.2.6.
- A skipped spec is not a pass. The runner reads jest's report after every
  run that wrote one, a failed run included. It names each spec file that
  ran no test, with the variable it reads that the runner does not set, and
  each one that failed to run before any test. It exits 1, even though jest
  exits 0, when a spec it gave jest is missing from jest's report, when a
  spec file runs no test or fails to run, or when no test runs at all. A
  failed run keeps jest's exit code and still names its skipped specs, so a
  money spec that stopped running shows in a run that is red for another
  reason (next points). `legacy-reward-manifest-resolution.standalone`
  reads `QA_LOCAL_MONGO_STANDALONE_URI` first, then falls back to the replica
  set.
- A test skipped inside a spec that ran is named and does not fail the run.
  It needs a variable the runner does not set: the mint reservation's TTL
  test needs `QA_LOCAL_MONGO_TTL_FAST=1` and `mongod --setParameter
  ttlMonitorSleepSecs=1`.
- A spec can fail on main too. On 3 Nov 2026 two failed on main for
  everyone, so the run with no paths exited 1 on every branch:
  `src/tasks/legacy-reward-schedulers.mongo.spec.ts` (#5418) and
  `test/quest-task-progress.e2e-spec.ts` (#5419). Before you blame
  your change for a red spec it does not touch, run that spec on
  `origin/main`. A red run is not a reason to skip the runner's FAIL lines:
  read them for a spec that ran no test.

`scripts/mongo-test-replset.mjs` fetches MongoDB 8.3.7 (the restore drill's
version) only from fastdl.mongodb.org, checks the archive's SHA-256 against
MongoDB's published file and the script's pin before extracting only
`bin/mongod`, whose own pinned hash is checked on every run. It caches it in
`.cache/mongodb/` (gitignored). `MONGO_TEST_CACHE_DIR` shares one copy across
worktrees: give an absolute path, because `npm -w` runs the script from
apps/api and a relative one resolves there. A folder other users can write
to is refused, and so is a build folder without its `mongod` (delete the
folder it names). The runner copies the verified `mongod` into its own
private data folder, checks the copy's hash, and starts that copy as a
single-node replica set on a free 127.0.0.1 port (no auth, no unix socket),
so a cache path through a symlink or a shared folder cannot swap the binary
before it starts. The private folder is in the system temporary folder: on a
host that mounts it noexec, set `TMPDIR` to one where programs may run.

It runs `npm test -- --no-watchman --json --outputFile=<report>
--runTestsByPath <src specs>` in apps/api, then `npm run test:e2e --` with
the same flags, `--maxWorkers=2` and the e2e specs. Each runs in its own
process group. A failed first run does not skip the second, and the first
failure's code is the exit code. It reads each jest report from its data
folder, and always stops mongod and deletes its data. A signal sent to the
runner alone (exit 130) reaches npm, jest and every jest worker.

A SIGKILL cannot be passed on:
- after `kill -KILL` to the runner's group, mongod stops, but the tests run
  on for about a minute, until they fail on the lost server;
- after `kill -KILL` to the runner alone, mongod keeps running too, and the
  tests can finish against it.

Stop what is left with the two commands the runner prints when the tests
start: `kill -- -<npm pid>` and `kill <mongod pid>`. The next run removes a
data folder (about 160 MB) whose runner and mongod have both ended. It keeps
one whose mongod still runs, and prints the command that stops it. Hosts:
macOS, Ubuntu 24.04. Its unit test runs in CI's `test:delivery-scripts`.
