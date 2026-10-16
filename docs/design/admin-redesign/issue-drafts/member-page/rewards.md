## What

The founder approved the Page 3 redesign (`/withdraw/[id]`) on 2026-10-14. It shows rewards inside the member's **All conversions** list:

- Each reward row has a type: **Prize**, **Giveaway** or **Compensation**.
- Its second line reads `reason · given by <admin>`.

The design also renames Create Reward (`/reward`) to **Rewards and compensation**. That page shows a server-side history with these columns: date, member, type, amount, reason, reference, given by.

Example row (example values only):

| Date | Type | Amount | Second line |
|---|---|---|---|
| 2026-10-14 | Compensation | 50.00 THB | Order not tracked, ref Shopee #EXAMPLE123 · given by Admin A |

The backend does not provide this today:

- **Create Reward** (`POST /withdraw/create-conversion-reward`) writes an approved conversion row.
  - Its only description is a free-text name, copied into `adv_sub1` and `adv_sub2`.
  - It has no type, reason or reference field.
  - The admin id is kept only as `reward_idempotency_actor_id`. The admin name is not on the row.
- **The Create Reward history is browser-only.** It lives in localStorage under `gogocash.admin.rewardTransactions.v2:<adminId>`.
  - Another admin, another browser or a cleared cache sees nothing.
  - No API lists past grants.
  - `GET /admin/activity` logs `conversion.reward_granted`, but it is a general audit log with no type or reference.
- **"Add extra cashback"** (`POST /admin/wallets/:userId/adjust`, type `credit`) writes a `walletadjustments` row.
  - That row counts in Withdrawable.
  - It never appears in All conversions, because `list-check-admin` reads only `conversions`.
  - The panel's comment says it does appear. On main it does not.
- **"Add extra cashback" mixes type and reason.** The picker is Giveaway / Reward / Others plus free text, and there is no reference field.

## Why it matters

- On the member page, a credit from "Add extra cashback" changes Withdrawable but has no row explaining it. Support cannot tell a member why the balance went up.
- Reward history is lost when an admin switches browser or clears storage. Admins cannot see each other's grants. Finance has no list to check against.
- Create Reward rows look like Involve orders (`source: 'involve'`, `offer_name: 'reward_conversion_quest'`). #3114 and #3127 (rule 5) already decided that cash payouts are their own record type, not orders.
- The two admin cash paths produce two different record shapes, so every report has to merge them by hand.

## Proposed change

1. **One reward record.** Extend the existing `walletadjustments` credit record instead of adding a new store. It is already separate from partner orders and already counted by `checkWithdraw`. It already has `reason`, `admin_id`, `admin_name` and an idempotency key. Add two fields:
   - `reward_kind`: `giveaway` | `prize` | `compensation`.
   - `reference`: optional text, up to 200 characters. It is required for `compensation`, for example partner + order number (#3127 rule 5).
   - `reason` stays required and becomes free text only, no longer the type. Debits are unchanged.
   - Keep the Create Reward money rules: THB or USD only, positive, at most 2 decimal places.
2. **One grant command.** Point the Rewards and compensation page at a single command, either `POST /admin/rewards` or the existing route. It writes the record from step 1.
   - It keeps today's checks: Idempotency-Key, X-Expected-Admin-Id, HQ-only, superadmin.
   - It keeps the activity entry and adds `reward_kind`, `reason` and `reference` to its metadata.
   - Quest rank payouts (`distribute-quest-rank`) and automatic GGQ prizes keep their current conversion path. They show as **Prize** when read.
3. **Fold "Add extra cashback" into the same command.** The wallet panel sends `reward_kind`, `reason` and `reference` and stops putting Giveaway/Reward into `reason`. `POST /admin/wallets/:userId/adjust` stays for debits.
4. **Member list (admin route only).** `POST /withdraw/list-check-admin/:userId` marks reward rows in `allConversions` with `row_kind: 'reward'`, `reward_kind`, `reason`, `reference`, `given_by` (admin name) and `given_at`. The rows come from three sources:
   - new reward records;
   - old `walletadjustments` credits (type taken from the old preset; "Others" shows no type);
   - old `reward_conversion_quest` rows (Prize when quest-linked; the old free-text name becomes the reason). These rows are already in the list today; they only gain labels.

   The customer `POST /withdraw/list-check` response must not change. Both routes share `listCheckWithdrawNew`, so add an admin-only option. There is no backfill and no data migration.
5. **History endpoint.** Add `GET /admin/rewards` with `page`, `limit`, `user`, `kind`, `from` and `to`. It uses the viewer role and the same geo scope as the wallet routes.
   - Each row has: date, member id, type, amount, currency, reason, reference, given by, source record id.
   - Rows come from the same three sources, newest first.
6. **Admin.**
   - Rename `/reward` to "Rewards and compensation" and add type and reference fields.
   - Replace the localStorage table with the history endpoint and delete `rewardTransactionStorage.ts`. Keep `rewardGrantCommand.ts`, which handles idempotency, not history.
   - Render reward rows in All conversions with the `reason · given by` line.
   - Fix the `UserWalletPanel` comment.
7. **Data contract.** Add the two new `walletadjustments` fields to the Mongo→Postgres contract and the draft DDL, then run the contract drift spec.
8. **Flag.** Put the Create Reward write switch (step 2) behind an API flag that is off by default. With the flag off, the old conversion write still runs, which is the rollback. The read-side changes (steps 4-6) need no flag. The founder turns the flag on after the change is proven on preview.

## Acceptance criteria

- [ ] With the flag on, a grant with type Compensation, a reason and a reference creates one `walletadjustments` credit with `reward_kind`, `reason`, `reference`, `admin_id` and `admin_name`.
- [ ] A retry with the same Idempotency-Key returns the same record and credits once (test).
- [ ] A Compensation grant without a reference returns 400.
- [ ] "Add extra cashback" on the member page creates the same record shape. Debits behave as on main.
- [ ] `POST /withdraw/check-admin/:userId` rises by exactly the granted amount for one grant through each path. Nothing is counted twice (test).
- [ ] `list-check-admin/:userId` returns reward rows with `row_kind`, `reward_kind`, `reason`, `reference`, `given_by` and `given_at`, including old adjustment credits and old reward conversions.
- [ ] The customer `list-check` response is byte-identical for the same member (contract test).
- [ ] `GET /admin/rewards` lists grants from every admin, newest first. It is paginated, filterable by member and type, and geo-scoped: a non-HQ admin sees only in-scope members.
- [ ] `/reward` shows the same history in a fresh browser after reload. Nothing reads or writes `gogocash.admin.rewardTransactions.v2`.
- [ ] The member page All conversions shows Prize / Giveaway / Compensation rows with `reason · given by <admin>`.
- [ ] The contract drift spec passes with the new fields.
- [ ] With the flag off, Create Reward behaves exactly as on main.

## Where to look

- `apps/api/src/withdraw/withdraw.controller.ts:619-650`: Create Reward route.
- `apps/api/src/withdraw/withdraw.controller.ts:221-226` (customer `list-check`) and `:229-249` (admin `list-check-admin`): both call `listCheckWithdrawNew`.
- `apps/api/src/withdraw/withdraw.service.ts:6173-6281`: `createConversionReward`. Name in `adv_sub1`/`adv_sub2` at `:6208-6209`, actor id at `:6232`, activity entry at `:6265`.
- `apps/api/src/withdraw/withdraw.service.ts:1821`, `:1900`, `:2308`: `listCheckWithdrawNew` reads conversions only.
- `apps/api/src/withdraw/withdraw.service.ts:1432`, `:1626-1668`: `checkWithdraw` adds `walletadjustments` to the balance.
- `apps/api/src/user/dto/create-conversion-reward.dto.ts:18-55`: grant DTO, no type, reason or reference.
- `apps/api/src/withdraw/schemas/conversion.schema.ts:308-321`: reward fields on conversions.
- `apps/api/src/admin/wallets/wallets.controller.ts:64`, `:136`: adjustments list and adjust routes.
- `apps/api/src/admin/wallets/wallets.service.ts:170-187` (`getAdjustments`), `:285-436` (`adjust`), `:391-405` (row written).
- `apps/api/src/admin/wallets/schemas/wallet-adjustment.schema.ts:7-48`: adjustment schema.
- `apps/api/src/admin/activity/admin-activity.controller.ts:22`, `:32`: audit log read.
- `apps/admin/src/app/(admin)/(others-pages)/reward/page.tsx:11`, `:19`: "Create Reward" page title.
- `apps/admin/src/components/reward/CreateRewardForm.tsx:195`, `:265`: payload and local history write.
- `apps/admin/src/components/reward/RewardTransactionSummaryTable.tsx:43-52`: history read from localStorage.
- `apps/admin/src/lib/rewardTransactionStorage.ts:20`, `:69-109`: localStorage store.
- `apps/admin/src/components/wallet/UserWalletPanel.tsx:33`, `:74`, `:84`, `:180-183`: wrong comment, THB credit, adjust call, reason presets.
- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:279-282`, `:940`: All Conversions data source.
- `packages/db/contracts/code/walletadjustments.json`, `packages/db/ddl/draft/money_core.sql:2037-2084`: data contract and DDL.

## Pre-existing

This is not a regression. Create Reward and the wallet adjust path have both been in the code since the subtree import on 2026-06-14. The browser-only reward history was added on 2026-06-27 (ee92d9d16) and moved to per-admin keys in #1658 (2026-08-10). The All conversions list has never read `walletadjustments`.

## Related

- #3114: same direction: one page replaces Create Reward, cash payouts become their own record type, and Compensation references an order. It does not cover server history, member-page rows or folding in "Add extra cashback". This issue can be the first slice of its cash half.
- #3127: rule 5 and H3. Compensation carries an order reference, and rewards are saved as Involve orders today.
- #3113: accountant role and two-person approval for money grants. That is out of scope here.
- #2890: master list for admin work that still needs a developer.
- A separate suspected bug: approved reward conversions may not count as Withdrawable. It is being filed on its own; link it here once it has a number. Turning on the flag in step 8 changes which balance line new grants use, so coordinate with it.