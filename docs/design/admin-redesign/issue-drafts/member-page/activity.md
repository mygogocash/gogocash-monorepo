## What

The founder approved the member page redesign ("Page 3", `/withdraw/[id]`) on 2026-10-14. It has an Activity card and an Activity page. Both list one member's events, newest first:

- withdrawal requested, approved, paid, rejected (and returned)
- cashback tracked and approved
- quest rewards
- rewards and compensation given by admins
- invite joined and invite reward
- GoGoPass / subscription renewals

No admin API returns this list. Today the data is spread over separate reads, and each one has its own shape:

- `POST /withdraw/list-check-admin/:userId` returns the whole withdraw list and the conversions as two separate arrays, with no pagination.
- `GET /admin/wallets/:userId/adjustments` returns admin credits and debits.
- `GET /admin/referrals/user/:userId` returns the friends this member invited.
- `GET /admin/gogopass/ledger?userId=` returns GoGoPass billing events.
- `GET /admin/transactions` merges conversions and withdrawals, but for all members. It has no member filter and no date range. It shows one row per record with its current status, not one row per event.
- `GET /admin/activity` reads `admin_activity_events`. That is the log of what admins did, not the member's timeline.
- `GET /notifications/activity` is the member's own Activity list in the app. It needs the member's own token. It only has rows written since 2026-09-12 (#2637). It has no admin rewards and no GoGoPass renewals.

The design needs one endpoint, for example `GET /admin/members/:userId/activity`. Example response (example values only):

```json
{
  "data": [
    {
      "id": "withdraw:000000000000000000000001:paid",
      "type": "withdrawal_paid",
      "title": "Withdrawal paid",
      "amount": 250.0,
      "currency": "THB",
      "status": "paid",
      "related_type": "withdraw",
      "related_id": "000000000000000000000001",
      "occurred_at": "2026-10-01T09:30:00.000Z"
    }
  ],
  "meta": { "total": 42, "page": 1, "limit": 20, "totalPages": 3 }
}
```

Query parameters: `type` (one or more), `from`, `to`, `search`, `page`, `limit` (max 100).

## Why it matters

- The Activity card and Activity page in the approved design cannot show real data.
- Today support must open Conversions, Finance, Referrals and Benefits & Scoring, then line up the dates by hand to answer "what happened to my money?".
- Members see an Activity list in the app, but admins cannot see the same history. Support can answer from incomplete information.

## Proposed change

1. **API route.** Add `GET /admin/members/:userId/activity` in a small new module under `apps/api/src/admin/`. Use `AuthAdminGuard` + `RolesGuard` and `@Roles('viewer')`, the same as the other admin reads.
2. **Member lookup and scope.** Resolve the member the way `listCheckWithdrawNew` does, and apply the same market scope check. A MyCashback-only id with no linked user returns an empty page.
3. **Sources.** Read existing records only. Nothing new is stored. Map them to events like this:
   - **Withdraws:** requested at `createdAt`, approved at `approved_at`, paid at `paid_at`, returned at `returned_at`. A rejection has no timestamp of its own, so use `updatedAt` and say so in the API docs.
   - **Purchase conversions:** tracked at `datetime_conversion`. Add an "approved" event only when the row records when it changed (`lifecycle_occurred_at`). Otherwise show the current status on the tracked event.
   - **Synthetic payout conversions** (`isSyntheticPayoutConversion`): `reward_conversion_quest` becomes a reward event and `referral_bonus_conversion` becomes an invite-reward event. They are never shown as cashback. Admin "Create Reward" also writes `reward_conversion_quest` today (#3114), so quest rewards and admin rewards share one type until #3114 splits them.
   - **Wallet adjustments:** an admin credit or debit, with its reason.
   - **Points:** quest points earned. Show points, not money.
   - **Referrals:** "friend joined" from the same source as `getUserSummary`, plus referral payouts.
   - **GoGoPass billing ledger** rows with this `user_id`: `initial`, `renewal`, `cancel`, `expiration`, `refund`, with `price_minor` and `currency`. Also include legacy subscription records if they are still written.
4. **Pagination.** Reuse the bounded merge from `/admin/transactions`:
   - Fetch the newest `skip + limit` rows from each selected source.
   - Merge them, sort by `occurred_at` descending, then slice.
   - Count each event type with the same type and date filters, so `total` is correct.
   - Search matches title, related id, offer name and adjustment reason, using an escaped regex.
5. **Response contents.** Return the amount and currency of each row. Never return bank account numbers, idempotency keys, email or phone.
6. **Audit.** Record each read with `recordAdminRead` (for example `member.activity_viewed`), the same way `list-check-admin` does.
7. **Admin UI.** In `WithdrawDetail`, add an Activity tab and an Activity card on User Info that shows the latest 5 events. The tab needs a type filter, a date range, search and pagination. Add the mock-mode response and a contract-parity test so mock mode returns the same shape.
8. **Route manifest.** Regenerate `packages/api-contract/route-manifest.json`.

## Acceptance criteria

- [ ] `GET /admin/members/:userId/activity` returns one member's events, newest first. Each event has `id`, `type`, `title`, `amount`, `currency`, `status`, `related_type`, `related_id` and `occurred_at`.
- [ ] A withdrawal that was requested, approved and paid shows 3 events, at its `createdAt`, `approved_at` and `paid_at`.
- [ ] A rejected withdrawal and a returned withdrawal each show as their own event.
- [ ] Purchase conversions show as cashback events. `reward_conversion_quest` and `referral_bonus_conversion` rows show as reward and invite-reward events, never as cashback.
- [ ] Admin wallet credits and debits show with their reason.
- [ ] The member's GoGoPass renewal, cancel, expiration and refund rows show with price and currency.
- [ ] `type`, `from`/`to`, `search`, `page` and `limit` work together. `limit` is capped at 100. `meta.total` matches the filtered count.
- [ ] A test with two members shows that one member's events never appear on the other's timeline.
- [ ] An admin outside the member's market gets the same refusal as on `list-check-admin`. A call without an admin session is refused.
- [ ] Each read writes one read row to `admin_activity_events` for this member.
- [ ] The response contains no bank account number, idempotency key, email or phone.
- [ ] A MyCashback-only id with no linked user returns an empty page, not a 500.
- [ ] The member page shows the Activity tab and card from this endpoint, with loading, empty and error states.
- [ ] Mock mode returns the same shape, checked by a contract-parity test.
- [ ] The route manifest is updated, and the API and admin tests pass.

## Where to look

- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:116-124`: the tab list, which has no Activity tab
- `apps/api/src/admin/transactions/transactions.service.ts:69-157`: global conversion + withdrawal merge with no member filter
- `apps/api/src/admin/transactions/transactions.service.ts:100-114`: the bounded per-source fetch to reuse
- `apps/api/src/admin/transactions/dto/transaction-query.dto.ts:11`, `:34`: only conversion/withdrawal types, no date range
- `apps/api/src/admin/activity/schemas/admin-activity-event.schema.ts:14`: `admin_activity_events`, the admin-actor log
- `apps/api/src/admin/activity/admin-activity-read.ts:197`: `recordAdminRead`
- `apps/api/src/withdraw/withdraw.controller.ts:233`: `list-check-admin/:userId`, read audit example
- `apps/api/src/withdraw/withdraw.service.ts:1821`, `:1857`, `:1869`: member lookup, market scope check, per-member withdraw read
- `apps/api/src/withdraw/schemas/withdraw.schema.ts:326`, `:337`, `:666`: `paid_at`, `approved_at`, `returned_at` (no `rejected_at`)
- `apps/api/src/withdraw/schemas/conversion.schema.ts:163`, `:299`: `datetime_conversion`, `lifecycle_occurred_at`
- `apps/api/src/withdraw/synthetic-payout-conversion.ts:20-21`, `:35`: reward and referral-bonus classification
- `apps/api/src/admin/wallets/wallets.controller.ts:64`: admin wallet adjustments per member
- `apps/api/src/admin/wallets/schemas/wallet-adjustment.schema.ts:8-27`: credit/debit, amount, reason, admin
- `apps/api/src/admin/referrals/referrals.controller.ts:147`: referral summary per member
- `apps/api/src/point/schemas/referral-payout.schema.ts:15`: `referralpayouts`
- `apps/api/src/point/schemas/point.schema.ts:6-24`: points rows
- `apps/api/src/admin/gogopass/admin-gogopass.controller.ts:106`: GoGoPass ledger with `userId` filter
- `apps/api/src/customer-billing/schemas/gogopass-billing-ledger.schema.ts:67`, `:102`, `:120`, `:131`: event type, price, time, member
- `apps/api/src/notification/notification.controller.ts:55`, `apps/api/src/notification/notification-activity.service.ts:94-144`: the member's own in-app Activity list (customer token only)
- `apps/api/src/notification/notification-event.catalog.ts:110-202`: events the in-app list covers
- `packages/api-contract/route-manifest.json`: route manifest

## Pre-existing

This is not a regression. The member page has never had a merged activity timeline. It has been in the monorepo since the admin import on 2026-06-14 (`9ada4fe3d`). The member's own Activity list was added on 2026-09-12 (#2637), for the app only.

## Related

- #3473: same approved redesign. An expired withdrawal should show as an event once that ships.
- #3114: admin rewards are stored as `reward_conversion_quest` conversions today. The timeline type should follow when they get their own record type.
- #3132: one admin search that shows everything linked to an order or member. Related view, different scope.
- #2302: the member's own in-app Activity list (closed, app only).
- #2222: admin reads must be audited (closed). This endpoint records a read.
- #2605: admin view of the referral payout ledger (closed). It is a source for invite rewards.