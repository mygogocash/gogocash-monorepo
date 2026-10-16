## What
The admin redesign for **Missing conversions** (design canvas, Page 5, approved by the owner on 15 Oct 2026) needs data the page and API do not give today.

**Claims list**
- Status pills: **New**, **Tracking** (the partner already reported the order), **Submitted**, **Approved** (not paid yet), **Paid**, **Rejected** (with the partner's reason).
- Frames with a count per stage (to send, submitted, approved, paid, rejected) that filter the list.
- Filters: Status, Partner, Brand, a search box (order ID, member, email, brand) and a filed-date range (7D / 30D / 90D / All).
- Member cell: full name with the user ID and a copy button. Tracking notes under the order ID: "*Shop Now link failed", "*No tracking found".

**Claim panel**
- A 5-step progress: member filed the claim → partner has the order (submitted by an admin, or tracked automatically) → partner approved → **partner paid GoGoCash** → member can withdraw.
- "Partner's answer": the partner's conversion ID, its status (including **Paid**), when it changed, and the member's cashback and whether it is withdrawable yet.
- Proof of purchase photos open full size and can be saved.
- "Add a note" sits under the Admin notes heading.

**Today**
- The list has no status filter and no search box, although the API accepts both. Only the New count is shown.
- Approved and Paid are not told apart. `expectedCashback` is always null.
- The claim detail is in-page state, not a URL. The global search link `/missing-orders?search=` is ignored.
- "Assign me" has no place in the new design. The assignee is never shown today either.

## Why it matters
The owner's rule is that GoGoCash gets paid first, then the member gets paid. The new panel shows that rule on every claim. It needs the partner's paid status and the member's cashback from the linked conversion. Today an admin also cannot find a claim by its order ID.

## Where to look
- `apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx`: stats 536-569, filters 571-631, detail 347-387, table 686-787.
- `apps/api/src/admin/missing-orders/missing-orders.service.ts`: list 347-423, stats 273-345, partner outcome 195-227, detail with `trackedConversions` 425-508.
- `apps/api/src/admin/missing-orders/dto/missing-order.response.dto.ts`: `expectedCashback` is always null.
- `packages/contracts/src/missing-order.ts`.

## Pre-existing
Yes. These are gaps in the current page and API, not a regression.

## Related
- #3115: the partner record decides, a claim links to its partner record, and deadline alerts. This issue builds the admin view on top of that.
- #3094: Shopee repeat claims.
- #3481: claims on the member page.
