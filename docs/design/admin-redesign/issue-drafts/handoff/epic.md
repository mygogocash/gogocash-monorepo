## What

The admin redesign was designed page by page with the founder between 14 and 15 October 2026. This epic hands the designs to the team for building. Pages 1–5 are approved. Page 6 (Brands) is a draft. The founder handed its review to the teammate who now owns the redesign (#3513).

| Page | Status | Ticket |
|---|---|---|
| Design guide: tokens, rules and 20 components | First version published | #3507 |
| 1 · Withdraw queue (light and dark) | Approved | #3508 |
| 2 · Withdraw: overview, list and detail panel | Approved | #3509 |
| 3 · Member profile (layout C) | Approved | #3510 |
| 4 · Rewards and compensation | Approved | #3511 |
| 5 · Missing conversions | Approved | #3512 |
| 6 · Brands | Draft, in review by the teammate who owns the redesign | #3513 |

## Where the designs are

- **Design canvas** (every page as clickable boards, sample data only): https://claude.ai/artifact/AFMbnMRy8Kqwer5f3cDVFK. Each board file holds the full source of that page. A board's View setting switches its states: `startView` on most boards, `stage` on the detail panel (`Panel.dc.html`) and `startStep` on Rewards.
- **Design guide** (tokens, brand book, status language, page patterns, 20 component cards): https://claude.ai/artifact/LjG4uiiGpcpJxk2RznLuN3
- Both links are private to the founder until the founder shares them from each page's Share menu. Ask the founder for access first.
- **Build source** (the parts the boards are generated from, the build script and the check and screenshot kits) is committed to the repo at `docs/design/admin-redesign/`. Start at its README.

## Rules every page follows (founder, 14–15 Oct 2026)

- Light mode only for new work. Dark mode was approved on Page 1 and is parked.
- Sentence case everywhere, even when a request is typed in Title Case.
- Date and time on one line: `dd/mm/yyyy · hh:mm`. In tables: the date on line 1, the time below in small grey.
- Mono font only for IDs, account numbers, IPs and links, always with a copy button. Phone numbers use the regular font.
- Member cell in every member table: full name in bold, then the user ID (mono, 12px) with a copy button.
- Frames side by side in a row have the same height. Short stat labels sit on the same line as the number.
- Every list gets the shared filter row: up to three labelled selects, a search box and "More filters".
- Card titles are the same as the page titles they open.
- Draft every section with sample data shaped like the real fields. An empty state is never the main view.
- Money rules: missing orders are claimed with the partner only (the partner pays GoGoCash, then the member is paid). Goodwill and compensation go through Rewards and compensation. Freezing a wallet needs a reason and records the admin. Confirming is one-way when it records an action: once ticked, the record shows who did it and when. A tick that only unlocks a final button can be unticked until that button is pressed, and pressing the button is final.

## How to build

Mirror the customer app's design-mix rollout: a per-page `NEXT_PUBLIC_ADMIN_DESIGN_MIX` flag, off on every lane. Each new page returns early when its flag is on and leaves the old code untouched. The admin lint gates (design-set, control-system, dark-pairs) need the guide's tokens registered, and the design-set and control-system baselines updated per page.

## Related

- #3343: Frontend shared components and tokens
- Backend gaps found while designing: #3473, #3477, #3478, #3479, #3480, #3481, #3482, #3483, #3484, #3502, #3503, #3504
