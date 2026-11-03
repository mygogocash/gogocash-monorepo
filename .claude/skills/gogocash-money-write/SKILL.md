---
name: gogocash-money-write
description: >
  Write money safely in the GoGoCash API: wallets, points, rewards,
  withdrawals, payouts, referral bonuses and member merges. Use before adding
  or changing code that credits, debits, reserves, schedules or moves a
  member's money or points; an idempotency key or effect hash; a per-member
  lock (withdraw_lock_seq, quest_task_award_lock_seq, NOT_MERGED); a merged,
  closed, disabled or frozen refusal; a Mongo transaction on a money path;
  or a real-Mongo spec (*.mongo.spec.ts or *.mongo.integration.spec.ts).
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
- Writers outside the lock (#5199, #5196): conversion ingest, check-ins,
  referral bonus points, `adminAddRewardConversionForQuest`. Do not add to
  them. If you touch one, take the lock or forward through the pointer.

## 2. The order: replay, then merged or missing, closed, disabled, frozen

1. A spent key replays first (section 3), before every refusal below, merged
   included. A paid retry must never hear "nothing was changed": the admin
   would pay the member again.
   - The points grant (`PointService`) and `createConversionReward` read the
     key first, and #3504's reward list reads it in `planRow` before any row
     is written. Copy them.
   - `commitWalletAdjustment` (the reward record path, and "Add extra
     cashback") still locks, and refuses merged, before it reads the key.
     So a reward that paid, whose answer was lost, and whose member was then
     merged, gets 409 "so nothing was changed. Use the account it was merged
     into" on its retry, which invites a second grant to the kept account.
     #5384 tracks the fix. Do not copy that order.
2. The lock matched nothing. Merged: 409 `MEMBER_ACCOUNT_MERGED`, thrown by
   `mergedAccountRefusal()`. Otherwise missing: the site's existing 400 or 404.
3. Closed (`isAccountClosed`: anonymized or deletion scheduled): 403
   `MEMBER_ACCOUNT_CLOSED`, for credits only. Withdrawals never call
   `isAccountClosed`, and a debit (a take-back) is not refused as closed. The
   reward contract's `adminV2RewardAccountClosed` also counts the merge
   pointer.
4. Disabled (`isAccountDisabled`: `disabled === true`): 403
   `MEMBER_ACCOUNT_DISABLED`. It comes after closed, because anonymizing also
   sets `disabled`. The points grant has it (#5325, founder R136): a member
   who cannot sign in would have stranded points.
5. Frozen (`isWalletFrozen`): 403 `MEMBER_WALLET_FROZEN`, for credits only. A
   debit (a take-back) still goes through.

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
- Any other writer (a withdrawal, a debit, a new kind of credit): ask before
  you add a refusal.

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
  prove nothing about the first send. A 400, a 422 and a coded 403 (closed,
  frozen) come after the key read, so they release it (`rewardKeyReleased`,
  `apps/admin/src/lib/rewardGrantCommand.ts`, #5358).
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

Two families in apps/api, each gated on its own variable:

```ts
// *.mongo.spec.ts (most of the money proof: the reward list, later payouts,
// frozen wallets, the money cut, the rewards summary, the dashboard share)
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// *.mongo.integration.spec.ts
const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;
```

- `optionalLocalMongoUri` (`src/test-support/local-mongo-uri.ts`) accepts a
  loopback `mongodb://` URI only; `docs/E2E_QA_PLAN.md` §7.10 has the
  convention.
- A random database name per run, `dropDatabase()` in `afterAll`, real
  schemas and services. After `createCollection`, `await
  Promise.all(models.map((m) => m.init()))`, or background index builds flake
  as WriteConflict 112 "catalog changes" (#5199 L3).
- CI sets neither variable, so both families skip there. Run the specs your
  change touches with the runner, and paste its output into the PR body.

```bash
npm run test:mongo -w gogocash-api        # every spec of both families it can run
npm run test:mongo -w gogocash-api -- src/admin/rewards/reward-list.mongo.spec.ts
```

- It sets `MONGO_TEST_URI` and `QA_LOCAL_MONGO_URI` to its replica set, and
  `MONGO_REPLICA_SET=1`. With no paths, it runs every spec of both families
  under `apps/api/src` that reads one of the two URI variables, and names the
  ones it leaves out.
- A skipped spec is not a pass. When a spec file runs no test, or no test
  runs at all, the runner exits 1 even though jest exits 0, and it names the
  variable the spec reads that it does not set. The runner leaves out the
  missing-orders specs (`MISSING_ORDERS_NATIVE_MONGO_URI`; the CLI spec also
  expects MongoDB 8.2.6). `legacy-reward-manifest-resolution.standalone`
  reads `QA_LOCAL_MONGO_STANDALONE_URI` first, then falls back to the replica
  set.
- A test skipped inside a spec that ran is named and does not fail the run.
  It needs a variable the runner does not set: the mint reservation's TTL
  test needs `QA_LOCAL_MONGO_TTL_FAST=1` and `mongod --setParameter
  ttlMonitorSleepSecs=1`.
- A spec can fail on main too. Before you blame your change for a red spec it
  does not touch, run that spec on `origin/main`.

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
host that mounts it noexec, set `TMPDIR` to one where programs may run. It
runs `npm test -- --no-watchman --json --outputFile=<report> <args>` in
apps/api, in its own process group, reads jest's report from its data
folder, and always stops mongod and deletes its data. A signal sent to the
runner alone (exit 130) reaches npm, jest and every jest worker. A SIGKILL
cannot be passed on: after `kill -KILL` to the runner or its group, mongod
stops, but the tests run on for about a minute, until they fail on the lost
server. Stop them with `kill -- -<npm pid>` (the runner prints the command
when the tests start). The next run removes the data folder (about 160 MB)
that a killed run left. Hosts: macOS, Ubuntu 24.04. Its unit test runs in
CI's `test:delivery-scripts`.
