## What
Owner decision (15 Oct 2026, design canvas Page 5):
- The admin submits a claim by ticking "I filed this order in <partner>'s Missing Conversion Tool."
- **Once ticked, it cannot be unticked.**
- A submitted claim shows only "Submitted by <admin> · dd/mm/yyyy · hh:mm".
- The Assigned column and "Assign me" are removed from the page.

Today:
- **Undo** (`PUT /admin/missing-orders/:id/unsubmit`) moves a Submitted claim back to New. It clears `partner_submitted_at`, `_by`, `_by_name` and `_to`, and keeps no history.
- Submit, unsubmit, notes and assign write no admin activity. There is no record of who did what beyond the latest submit fields.
- `partner_submitted_by_name` can be saved as an empty string when the token has no username or email.
- "Assign me" saves only an admin ID that is never shown.

## Why it matters
- An undone submit can lead to the same claim being filed twice, and partners reject repeats (#3094).
- This is a money path, so each hand-off to a partner should leave a permanent record of who sent it and when.

## Where to look
- `apps/api/src/admin/missing-orders/missing-orders.controller.ts` 118-165.
- `apps/api/src/admin/missing-orders/missing-orders.service.ts`: submit 664-682, unsubmit 704-722, assign 616-618.
- `apps/admin/src/lib/api/adminModulesApi.ts` 1104-1134 (client calls).
- Admin activity events, the same place as `conversion.claim_attach`.

## Pre-existing
Yes. This is current behaviour.

## Related
- #3115: claim statuses and removing admin approve/reject.
- #3094.
