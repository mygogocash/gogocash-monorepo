## What

- The founder approved the member page design ("Page 3", `/withdraw/[id]`) on 14 Oct 2026. Its "Wallet and conversions" area has a **Missing conversions** block.
- The block lists this member's **open** claims: New (`pending`) and Submitted (`under_review`). Each row shows order id, shop, amount and filed date. Submitted rows show **Submitted by** (admin name and time). New rows have a **Submit to partner** button.
- Approved and rejected claims are not in the block. They show inside the member's **All conversions** list.
- `GET /admin/missing-orders` cannot return one member's claims:
  - Its query takes `page`, `limit`, `status`, `search`, `from`, `to` and `offerId`. There is no `userId`.
  - `search` is a case-insensitive text match on order id, customer name, customer email and shop name. It does not match the member id, and a name like "Ann" also returns other members' claims.
  - `status` takes one value only. "Open" needs two calls and two paginations.
  - A legacy stored `investigating` claim reads as Submitted, but `status=under_review` does not match it.
- Already in place, no change needed:
  - Every claim row already returns `userId`, `partnerSubmittedAt`, `partnerSubmittedByName` and `partnerSubmittedTo`.
  - `PUT /admin/missing-orders/:id/submit` records who sent the claim and when. It refuses (409) an order that is already tracked.
- The member page has no claims section today.

## Why it matters

- To see a member's claims, an admin has to leave the member page, open Missing Conversions and search by name or email. The results can include other members.
- An admin who does not see the member's open claims next to their conversions can file or send a claim twice. The partner rejects repeat claims (#3094).
- Founder rule: a missing order is claimed only through the partner. The member is paid only after the partner pays GoGoCash. The block shows claim state and the Submit step only. It must not offer approve, pay or credit.

## Proposed change

1. **API: member filter.** Add an optional `userId` to the list query. Validate it as a Mongo id and filter `user_id` exactly. Keep the market scope: a member outside the admin's markets gives an empty page.
2. **API: several statuses.** Let `status` take a comma list of `pending`, `under_review`, `approved`, `rejected`, for example `status=pending,under_review`. `under_review` also matches a stored `investigating`. Unknown values stay a 400. A single value works as today.
3. **API response:** no change. `partnerSubmittedAt` and `partnerSubmittedByName` are already in each row and stay admin-only.
4. **Admin client:** add `userId` to `getMissingOrders`. Update the admin mock so mock mode filters by `userId` and by the status list.
5. **Admin member page, open claims:** add the Missing conversions block. It reads `getMissingOrders({ userId, status: "pending,under_review" })`. Submitted rows reuse the existing "Submitted … by …" line. Submit to partner on New rows calls the existing submit route and shows the API's 409 message as is.
6. **Admin member page, resolved claims:** read the same list with `status=approved,rejected` and show those claims in All conversions with a "Claim" tag. Use the wording from #3115.
7. **No migration and no flag.** Claim volume is small. Add a `user_id` index only if an explain shows a slow collection scan.

## Acceptance criteria

- [ ] `GET /admin/missing-orders?userId=<id>` returns only that member's claims, and `meta.total` counts only theirs.
- [ ] An invalid `userId` returns 400.
- [ ] A market-scoped admin who asks for a member outside their markets gets an empty page.
- [ ] `status=pending,under_review` returns New and Submitted claims in one page, newest first, including a legacy `investigating` claim.
- [ ] Calls with one `status`, or with no `userId`, return the same results as before. Existing specs pass.
- [ ] On the member page, each Submitted row shows "Submitted by <admin> · <time>" from `partnerSubmittedByName` and `partnerSubmittedAt`.
- [ ] Submit to partner moves a New claim to Submitted and the block refreshes. An already-tracked order shows the 409 message and stays New.
- [ ] Approved and rejected claims appear in All conversions and not in the open block.
- [ ] The block has no approve, reject, pay or credit action.
- [ ] Admin mock mode filters by `userId` and by the status list.
- [ ] An API spec covers the member filter, the market scope, the status list and the legacy status. An admin test covers the block's loading, empty, error and Submitted states.

## Where to look

- `apps/api/src/admin/missing-orders/dto/missing-order.dto.ts:11-49`: list query. No `userId`; `status` is one value (22-27).
- `apps/api/src/admin/missing-orders/missing-orders.service.ts:347-423`: `findAll`. Market scope 362-373, status 377-383, search 384-395.
- `apps/api/src/admin/missing-orders/missing-orders.controller.ts:59-67`: list route. 118-134: submit route.
- `apps/api/src/admin/missing-orders/missing-orders.service.ts:636-683`: submit sets `partner_submitted_*` and returns 409 for a tracked order.
- `apps/api/src/admin/missing-orders/dto/missing-order.response.dto.ts:51,83-89`: `userId` and `partnerSubmitted*` are already returned.
- `apps/api/src/admin/missing-orders/missing-order-status.ts:9`: legacy `investigating` reads as `under_review`.
- `apps/api/src/offer/schemas/missing-order.schema.ts:150-160`: `user_id` has no index; `status` has one.
- `apps/admin/src/lib/api/adminModulesApi.ts:1065-1095`: `getMissingOrders` params. 1118-1121: `putMissingOrderSubmit`.
- `apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx:254-274`: the list sends only page, limit, from, to and offerId.
- `apps/admin/src/components/missing-orders/partnerTrackingText.ts:15-18,168-190`: New/Submitted labels and the "Submitted … by …" line.
- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:105-123`: member page tabs. There is no claims section.
- `apps/admin/src/lib/mockAdminFeatures.ts:1407-1425`: mock list filters.

## Pre-existing

Not a regression. The list endpoint has had no member filter since the API was imported (14 Jun 2026). The current search fields date from 18 Jul 2026. Submit and the `partner_submitted_*` fields came with #2823 (26 Sep 2026).

## Related

- #3115: claim statuses and "the partner record decides". The block follows its wording and must not bring back admin approve/reject.
- #3094: repeat claims of tracked orders. Submit already blocks these, and the block makes open claims visible.
- #3132: one admin search box. It can reuse the `userId` filter for a member's linked claims.
- #2890: epic on admin working without developer help.