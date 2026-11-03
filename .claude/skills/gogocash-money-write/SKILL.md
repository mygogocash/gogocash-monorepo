---
name: gogocash-money-write
description: >
  Write money safely in the GoGoCash API: wallets, points, rewards,
  withdrawals, payouts, referral bonuses and member merges. Use before adding
  or changing code that credits, debits, reserves, schedules or moves a
  member's money or points; an idempotency key or effect hash; a per-member
  lock (withdraw_lock_seq, quest_task_award_lock_seq, NOT_MERGED); a merged,
  closed, disabled or frozen refusal; a Mongo transaction on a money path;
  or a *.mongo.integration.spec.ts. Also how to run those specs on a real
  replica set with `npm run test:mongo -w gogocash-api`.
---

# Money writes: lock, refuse, key, cut, prove on real Mongo

The money invariants are the founder's: "Decided invariants" and "Money
principles" in [gogocash-founder-decisions](../gogocash-founder-decisions/SKILL.md).
This skill is how the code keeps them. Admin routes:
`gogocash-admin-api-endpoint`. Money PRs open as a Draft (`gogocash-ship-pr`).

## 1. Lock the member row first, inside the transaction

```ts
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
```

- Helpers: `src/user/merged-account-lock.ts` (`NOT_MERGED`, `refuseIfMerged`)
  and `src/admin/wallets/frozen-wallet-refusal.ts` (the projection, the checks
  and the refusals).
- Lock sites today: `WithdrawService.runSerializedWithdraw`,
  `WithdrawService.createConversionReward` (rewards and quest rank prizes),
  `commitWalletAdjustment`, `PointService.assertAdminPointRecipientOpen`,
  `QuestTaskProgressService.acquireAwardCapacity`,
  `WalletsService.changeFreezeState`. A new writer joins the list in the
  `merged-account-lock.ts` comment.
- A read is not a lock. A lean read in the transaction never conflicts with an
  open merge, so it commits around it onto the closed account (#5199 round 3,
  probe E). The `$inc` on the row (which freeze, deletion and merge also
  write) is what makes two writers meet.
- Writers outside the lock (#5199, #5196): conversion ingest, check-ins,
  referral bonus points, `adminAddRewardConversionForQuest`. Do not add to
  them. If you touch one, take the lock or forward through the pointer.

## 2. Refuse in a fixed order: missing, closed, disabled, frozen

On the locked row, before any write:
1. The lock matched nothing. Merged: 409 `MEMBER_ACCOUNT_MERGED`, thrown by
   `mergedAccountRefusal()`. Otherwise missing: the site's existing 400 or 404.
2. Closed (`isAccountClosed`: anonymized or deletion scheduled): 403
   `MEMBER_ACCOUNT_CLOSED`, for credits only, where the founder decided it:
   the points grant (`closedAccountPointsRefusal`, #5124) and Create Reward
   (`closedAccountCreditRefusal`, #3504 S0, #5319), both its reward record
   (`commitWalletAdjustment` with `refuseClosedAccount: true`) and its
   conversion path in `createConversionReward`. Quest rank prizes and "Add
   extra cashback" do not check it, withdrawals never call `isAccountClosed`,
   and a debit (a take-back) is not refused as closed. #3504's reward list is
   decided too: a row paid now, and a later payout at pay time (R125). Any
   other writer is the founder's call: ask (`gogocash-founder-decisions`)
   before you add it. The reward contract's `adminV2RewardAccountClosed` also
   counts the merge pointer.
3. Disabled (`isAccountDisabled`: `disabled === true`): 403
   `MEMBER_ACCOUNT_DISABLED`, on the points grant only
   (`PointService.assertAdminPointRecipientOpen`, #5325, founder R136): a
   member who cannot sign in would have stranded points. It comes after
   closed, because anonymizing also sets `disabled`. Refusing a disabled
   account on another writer (Create Reward, extra cashback) is the founder's
   call: ask (`gogocash-founder-decisions`) before you add it.
4. Frozen (`isWalletFrozen`): 403 `MEMBER_WALLET_FROZEN`, for credits only. A
   debit (a take-back) still goes through. Quest rank prizes skip only this
   check until founder batch question 5 is answered.

- All four codes are in `FEATURE_ERROR_CODES`. The closed, disabled and
  frozen checks and refusals live in `frozen-wallet-refusal.ts` (project
  `MEMBER_CREDIT_STATE_PROJECTION` so `disabled` is read); the merged one in
  `merged-account-lock.ts`. Every refusal writes nothing, and any stored
  pointer (`''`, `0`, `{}` included) reads as merged.
- A replay of a paid key wins over closed, disabled and frozen: run the key
  check (section 3) first, so a paid retry never gets a 403 (#5137 LOW-1).
- Pin the order with a member both closed and frozen (#5197 round 2 L1), and
  on the points grant one both closed and disabled.

## 3. Idempotency key and stored effect hash

Model: `commitWalletAdjustment` (`admin/wallets/wallet-adjustment-command.ts`).
Not `createConversionReward` or the points grant (`PointService`, before
`assertAdminPointRecipientOpen`): both read their key before the lock, so
there a paid replay wins even over the merged refusal.
- One key per intent, resent on every retry (a new key after Cancel then Apply
  let a month run twice, #5191). Unique per member (`walletadjustments`:
  `{ user_id: 1, idempotency_key: 1 }`), read in the transaction after the
  lock (#5197 round 3 L2).
- Same key and hash: replay the stored answer. Same key, other hash: 409.
  Any 409 on a keyed money write is final for that key: the client shows the
  message and never sends a new key for the same intent.
- Of the key codes, only `IDEMPOTENCY_KEY_ALREADY_SETTLED` reaches a client.
  `SanitisedExceptionFilter` strips the rest (the withdraw path's
  `IDEMPOTENCY_KEY_EFFECT_MISMATCH`, `REWARD_KEY_ALREADY_GRANTED_AS_RECORD`),
  so the client gets the message only. To branch on one, add it to
  `FEATURE_ERROR_CODES` and to `PINNED_FEATURE_ERROR_CODES`
  (`common/sanitised-exception.filter.spec.ts`, which also fails a listed code
  nothing throws) in the same PR, with a spec through the filter; a mock never
  sends a code the server strips.
- The hash covers what the client sends for the intent, and nothing the
  server mints or a later step sets. `walletAdjustmentEffectHash` hashes
  `JSON.stringify` of a canonical object: amount, currency, reason and
  type; with a reward kind, also `reward_kind` and `reference`; with a
  compensated order, also its three order fields. Copy the key order from that
  function, never from a list: the string must match the admin's twin
  (`apps/admin/src/lib/walletAdjustmentCommandStorage.ts`) byte for byte.
  Change both. A request to an existing route that sends no new field keeps
  its old hash.
- #3504's reward list adds only `pay_at` to the effect, for a row paid now
  and a later payout alike: the instant in UTC milliseconds
  (`adminV2RewardPayAtMs`), or null when the row sent none, never the text.
  The same instant written with another offset is the same `pay_at`
  (`packages/contracts/src/admin-v2-rewards.ts`). `scheduled_id` (minted by
  the server) and `late` (set when the payout runs) are stored on the record
  and never hashed (#5197 round 2 L5), so the same list sent again replays,
  even after its `pay_at` has passed. A later payout has no wallet
  adjustment until it pays, so its effect is kept on the scheduled payout
  under the same key.

## 4. Amounts: minor units, cut, per currency

- Integer minor units per currency. Cut toward zero, never round:
  `cutMoneyToMinor` and `cutMoney2`, or `cutMoneyToMicro` for USD and token
  micro-unit lanes (`@gogocash/contracts`). In an aggregation:
  `cutMoney2Expression` (`withdraw/cut-money.ts`).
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

## 10. Real-Mongo integration specs

```ts
const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;
```

- `*.mongo.integration.spec.ts`, a random `dbName` per run, `dropDatabase()`
  in `afterAll`, real schemas and services. After `createCollection`, `await
  Promise.all(models.map((m) => m.init()))`, or background index builds flake
  as WriteConflict 112 "catalog changes" (#5199 L3).
- CI does not set `MONGO_TEST_URI`, so these skip there. Run them and paste
  the output into the PR body. "N skipped" means the URI was not set.

```bash
npm run test:mongo -w gogocash-api        # every *.mongo.integration.spec.ts
npm run test:mongo -w gogocash-api -- src/admin/member-merge/member-merge-write.mongo.integration.spec.ts
```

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
runs `npm test -- --no-watchman <args>` in apps/api with `MONGO_TEST_URI`
set, in its own process group, and always stops mongod and deletes its data.
A signal sent to the runner alone (exit 130) reaches npm, jest and every
jest worker. Hosts: macOS, Ubuntu 24.04. Its unit test runs in CI's
`test:delivery-scripts`.
