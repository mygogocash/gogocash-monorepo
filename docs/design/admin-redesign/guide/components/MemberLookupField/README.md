# MemberLookupField

One box that finds a member by email, phone number or member ID as the admin types, and shows who it found.

## When to use

- Picking one member for an action: Give rewards (page 4), the Customer inbox (12), Give points (63), the other account in Merge (3).

Not for:

- Searching a list of members. The lookup matches exactly and returns one member or none.
- Showing a member the page already knows. Use MemberCell.

## What you provide

- `label` ("Member"), `value` and `onValueChange`: the typed text.
- `onMemberChange`: the member when one is found (`userId`, `name`, `status`, `walletFrozen`, `walletFrozenAt`, `matchedBy`), and null as soon as the text changes. A frozen wallet or a disabled account is still a found member: the page decides what it blocks (Give rewards keeps Review off for a frozen wallet).
- `frozenNote`: what a frozen wallet means on this page ("Can't receive rewards.").
- `hint`: the helper line before anything is found. `disabled`.

## Anatomy and sizes

- A FormField box: the label above, the box, the helper line under it.
- Found: the `accent` line with its ring, the tick-in-circle icon in the box, "Member found by email." in `accent-strong`, and the member under the box as a MemberCell (the user ID alone with its copy button when the account has no name).
- Not found: the `danger` line, the cross-in-circle icon, "No member with this member ID, email or phone. Check it and try again."
- More than one account: the same look, "More than one member matches this. Search by member ID instead."
- Wallet frozen: the `danger` line, the crossed-wallet icon, the Freeze pill, "Wallet frozen since 20/10/2026 · 11:00." and the page's note; the member under the box.
- Disabled account: the plain line, a neutral "Disabled" pill, "Member found by member ID. This account is disabled."
- Refused or failed: the `danger` line and the API's words as they came. A server or network failure reads "Could not look up the member." and offers Try again under the box.
- While a lookup runs: "Looking up the member" in `caption` `ink-faint` under the box.

## States

- Typing: nothing is looked up until the text is whole (a 24-character member ID, a full email, or a phone number with at least 9 digits) and typing has paused for 400ms. The route allows 30 lookups a minute per admin.
- Looking up, found, not found, more than one, wallet frozen, disabled, too long (over 254 characters: "Enter an email, a phone number or a member ID."), refused (403), rate limited (429, with Try again), failed (with Try again).
- A reply for text that has changed since is dropped.

## Keyboard and screen readers

- The box is named by its label. The helper line is a live region from the first render and describes the box; each lookup's answer is a new node in it, so the same answer twice is announced twice.
- The area under the box is busy (`aria-busy`) while a lookup runs; the helper line never is.
- It opens nothing and handles no Escape: Escape reaches the panel or dialog around it.

## Do / Don't

- Do let it look up by itself. There is no Find button.
- Do show only what the lookup returns: the name (the username today, decision D3), the user ID, the account status and the wallet freeze.
- Don't log, store or send the typed text anywhere else: it is an email or a phone number.
- Don't ask the admin to type more after "not found": the lookup matches exactly.

## Source

- `apps/admin/src/redesign/ui/MemberLookupField.tsx` and its test.
- The contract `packages/contracts/src/admin-v2-shared.ts` (BE-05, `GET /admin/members/lookup?q=`), the client `apps/admin/src/lib/api/adminV2SharedApi.ts` (`lookupMember`), and the mock `apps/admin/src/lib/mockAdminV2Shared.ts` (`NEXT_PUBLIC_ADMIN_V2_MOCK="member-lookup:refused"`, `error` or `empty`).
- `docs/design/admin-redesign/canvas/project/RewardsIdCheck.dc.html`: found, not found and frozen (owner, 15 Oct 2026). Merge (#4337): the not-found words.
