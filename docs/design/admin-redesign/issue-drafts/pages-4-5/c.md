## What
The admin redesign for **Rewards and compensation** (design canvas, Page 4, 15 Oct 2026) gives rewards in a way the API does not support yet.

**Member ID check**
- The ID is checked as soon as the box holds 24 characters, with no Find button.
- Results: found (green tick), not found (red cross), or wallet frozen (red crossed-out wallet and a "Freeze" pill).
- Review reward stays off until the member is found.

**One settings frame**
- Fields: Type, Reference (optional), Currency, Amount, **Paid date**, **Paid time (required)**, Reason, and Given by (the signed-in admin, read-only).

**Several members at once**
- Each "Review reward" adds a card to a "Ready to give" list. The settings stay for the next member ID.
- One tick ("I checked all N members, amounts and paid dates") then **gives them all**.

**Scheduled payouts**
- A paid date and time later than now shows a "Scheduled" pill. The reward goes into the wallet at that time.

**Duplicate warning**
- If the member already got the same reference, the admin sees a warning that does not block. For example: "arun.w already got Ticket 4855 on 14/10/2026 · 10:20".

**Today**
- Rewards are created one at a time by `POST /withdraw/create-conversion-reward` (superadmin + MoneyApproval, `Idempotency-Key`). They are credited immediately.
- There is no batch call, no scheduled credit and no admin member lookup that returns frozen-wallet state.
- There is no query for earlier rewards by member and reference.

## Why it matters
- Campaign winners are rewarded in groups, and payouts are announced for a set date and time.
- A frozen wallet must not receive a reward.
- The same reward must not be paid twice by mistake.

## What to build (proposal)
- **Batch give:** one confirmation and one idempotency key per row. Return a result for each row; decide between all-or-nothing and per-row before building.
- **Scheduled credit:** store the reward as scheduled and credit it from a job at the paid time. It can be cancelled before then and shows as Scheduled in Given rewards.
- **Member lookup by ID:** name, username, country, and wallet frozen with since when.
- **Earlier rewards** by member and reference, for the warning.
- **A maximum per reward** is not decided yet; the owner will confirm.

## Where to look
- `apps/api/src/withdraw/withdraw.controller.ts` 619-640 and `withdraw.service.ts` (`createConversionReward`).
- The users wallet-freeze fields (see #3479).

## Pre-existing
These are new needs from the redesign. The current Create Reward page gives one reward at a time.

## Related
- #3483: one reward record with type, reason, reference and given by. This issue builds on it.
- #3479: freeze reason and log.
- #3488: rewards became withdrawable.
