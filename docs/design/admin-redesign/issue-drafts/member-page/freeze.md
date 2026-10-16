## What

The approved member page redesign ("Page 3", `/withdraw/[id]`, approved 2026-10-14) has a **Wallet freeze** section. It shows:

- the current status (Active / Frozen);
- a **required reason** when an admin freezes or unfreezes;
- which admin froze or unfroze the wallet;
- a **Freeze log** with date, action, reason, admin and role.

The backend does not provide any of this today:

- `PUT /admin/wallets/:userId/freeze` and `/unfreeze` take no body. The admin client sends `{}`, and the controller has no DTO.
- No reason is stored anywhere.
- `users.wallet_frozen_by` exists in the schema, but nothing ever writes it.
- The `wallet.frozen` and `wallet.unfrozen` activity rows have empty `metadata`. They have the admin id and label, but not the reason and not the role. The role is on the request actor and is dropped when the row is written.
- No endpoint returns the freeze history of one member.
- Freeze rows have no `metadata.market`. A market-scoped admin can freeze a member in their market but cannot see that row in Platform Activity.
- Freezing an already-frozen wallet re-stamps `wallet_frozen_at` and logs a second row.

## Why it matters

- A freeze blocks member withdrawals and admin payout approval. Admins cannot see why a wallet was frozen, so they cannot safely decide when to unfreeze it.
- When a member contacts support about a frozen wallet, support has no recorded reason to work from.
- The audit trail for a compliance control is incomplete. The record shows who acted and when, but not why or in which role.
- The approved page cannot be built against real data until these fields and the log exist.

## Proposed change

1. **API body.** Add a DTO to freeze and unfreeze with a required `reason`: trimmed text, 5 to 500 characters. 500 matches the wallet adjustment reason. A missing or out-of-bounds reason returns 400 and writes nothing.
2. **One transaction.** Write the user update and the activity row in one Mongo transaction with `appendRequired`, like `wallet.adjusted` already does. Use a conditional update, so freezing a frozen wallet or unfreezing an active one returns 409 and writes nothing.
3. **User fields.** Freeze also sets `users.wallet_frozen_by` to the admin id. Do not add a new user column. The reason lives in the log. This keeps the Mongo→Neon data contract unchanged.
4. **Activity metadata.** Write `{ reason, actor_role, market }` on `wallet.frozen` and `wallet.unfrozen`. `market` comes from the member's market and makes the rows visible to market-scoped admins in Platform Activity.
5. **Log endpoint.** Add `GET /admin/wallets/:userId/freeze-log`:
   - role `viewer`, with the same scope check as the other wallet routes;
   - reads `admin_activity_events` for this user with action `wallet.frozen` or `wallet.unfrozen`, newest first, paginated;
   - uses the existing `entity_type, entity_id, occurred_at` index;
   - returns `occurred_at`, `action`, `reason`, `actor_label`, `actor_role`;
   - rows written before this change return `reason: null` and `actor_role: null`.
6. **Detail endpoint.** `GET /admin/wallets/:userId` also returns `wallet_frozen_by`.
7. **Admin UI.**
   - `putWalletFreeze` and `putWalletUnfreeze` send `{ reason }`.
   - When the Freeze switch changes, the panel shows a required reason field. Save stays disabled until the reason is valid.
   - The member page shows the current reason and admin from the newest log row.
   - It also renders the Freeze log table, with dates on the Asia/Bangkok clock and "Not recorded" for older rows.
8. **Release order.** Ship the admin change first or in the same promote. The current API ignores the body, so sending `reason` early is safe. Once the API requires a reason, an old admin build gets a 400 instead of a silent freeze.
9. **Housekeeping.** Update the `wallet_frozen_by` retention label in `user-account-deletion.spec.ts`. It will then hold an admin id, not an operation name. Keep the reason admin-only, like the adjustment reason today, and do not return it on any customer endpoint.

## Acceptance criteria

- [ ] Freeze and unfreeze without a reason, or with fewer than 5 or more than 500 characters after trimming, return 400. The user document and the activity log stay unchanged.
- [ ] A valid freeze sets `wallet_frozen`, `wallet_frozen_at` and `wallet_frozen_by`, and writes one `wallet.frozen` row with `metadata.reason`, `metadata.actor_role` and `metadata.market`, all in one transaction. If the activity write fails, the freeze is rolled back.
- [ ] A valid unfreeze writes one `wallet.unfrozen` row with the same metadata.
- [ ] Freezing a frozen wallet, or unfreezing an active one, returns 409 and writes nothing.
- [ ] `GET /admin/wallets/:userId/freeze-log` returns this member's freeze and unfreeze rows, newest first and paginated. A viewer can read it. An out-of-scope admin gets the same refusal as the other wallet routes.
- [ ] Rows written before this change appear in the log with `reason: null` and `actor_role: null`, and the admin shows them as "Not recorded".
- [ ] A market-scoped admin sees new freeze rows for their market in Platform Activity.
- [ ] The admin panel blocks Save until a valid reason is entered for a freeze change. The member page shows the current reason, the admin and the Freeze log.
- [ ] Service and controller specs cover each case above. The existing freeze and unfreeze specs are updated to pass a reason.
- [ ] No customer-facing endpoint returns the reason.

## Where to look

- `apps/admin/src/lib/api/adminModulesApi.ts:1152-1160` — the client sends `{}`.
- `apps/admin/src/components/wallet/UserWalletPanel.tsx:56-69`, `:119-153` — freeze switch and save flow, no reason.
- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:1855-1860` — where the panel mounts on `/withdraw/[id]`.
- `apps/api/src/admin/wallets/wallets.controller.ts:72-90` — no body or DTO.
- `apps/api/src/admin/wallets/wallets.service.ts:189-236` (freeze), `:238-283` (unfreeze), `:144-167` (detail response), `:408-425` (`wallet.adjusted` precedent: `appendRequired` in a transaction with `metadata.reason`).
- `apps/api/src/admin/wallets/dto/wallet.dto.ts:61-66` — reason bounds precedent.
- `apps/api/src/admin/wallets/wallets.service.spec.ts:105-137` — current freeze and unfreeze specs.
- `apps/api/src/user/schemas/user.schema.ts:193-201` — `wallet_frozen_by` declared, never written.
- `apps/api/src/admin/activity/admin-activity.actor.ts:4-8`, `:36-43` — the role is on the actor.
- `apps/api/src/admin/activity/admin-activity.service.ts:226-228` (market filter), `:307-318` (role not persisted).
- `apps/api/src/admin/activity/schemas/admin-activity-event.schema.ts:68-72` — the per-entity index.
- `apps/api/src/user/user-account-deletion.spec.ts:2383-2385` — retention labels for the freeze fields.
- `apps/api/src/withdraw/withdraw.service.ts:870-874`, `apps/api/src/admin/admin.service.ts:873-893` — what a freeze blocks.

## Pre-existing

Not a regression. The freeze and unfreeze endpoints and the unused `wallet_frozen_by` field date from a6c217640 (2026-04-16, "feat: add all admin backend modules (Phases 2-6)"). The activity rows with empty metadata date from #373 (2026-07-19).

## Related

- #2222: audit log read events. It lists `wallet.frozen` as an existing mutation action. It covers reads, not freeze reasons.
- #2890: epic to make admin work without developer help. A recorded freeze reason supports that goal.