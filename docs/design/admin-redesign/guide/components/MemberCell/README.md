# MemberCell

The member cell for tables and lists: the **username (D3 / #3667)** in bold, with the user ID under it and a copy button. Kit file under `#4350` (`apps/admin/src/redesign/ui/MemberCell.tsx`).

## When to use

- Every table row or list entry that shows a member.
- Anywhere an admin needs to match a record to a member. The ID is there to copy into a ticket or a reward.
- Do not use it for:
  - Admins and partners. Admins show as the neutral pill "ploy.k · Approver" in tables, and as plain text in running text. Partners and brands are plain text.
  - Contact details. Those belong in the member's detail list.

## What you provide

- `name`: the username (D3), as `AdminV2MemberName.displayName` or a trimmed username string. Null or blank means the cell shows the user ID alone.
- `id`: the user ID, 24 hex characters, for example "66f1c2a9e4b07d3a1c5e8f20".
- Copy label: "Copy user ID of" plus the username when present; otherwise "Copy user ID".

## Anatomy and sizes

- With a username: two lines in a column with 2px (`space-2`) between them. The column has `min-width: 0`.
- Name: `body-strong` (14/20, 700) in `ink`, with `overflow-wrap: anywhere` so it stays inside the cell.
- User ID line: a row with `align-items: center`, 2px (`space-2`) between the ID and its button, and `max-width: 100%`.
- With no username: only the ID line (same IdCopy as above).
- ID: `id` (12/16, mono) in `ink-muted`, with `white-space: nowrap`, so the ID never wraps.
- Copy button: 24px square with `margin: -4px 0`, so the line stays 16px tall and the row height does not change. Transparent fill, `radius-sm` (6px) corners, `ink-muted` icon at 14px.
- Accessible name: `aria-label` and `title` both name the copy action as above.
- Column width: the cell sits in a 204px column, the Page 5 Member width. The 24-character ID and its 24px button (about 199px) fit in it.

## States

- Default with username: the name and the ID line, as above.
- No username: the ID line alone with "Copy user ID".
- The copy button has no separate pressed or copied state in the source.

## Do / Don't

- Do show the username (D3) in `body-strong`, with the user ID below it in `id` and its copy button.
- Do keep the ID on its own line. It never wraps or shrinks.
- Do show the user ID alone when the account has no username — never fall back to email in the cell.
- Don't set the name in mono. Mono is for IDs, account numbers, IPs and links only.
- Don't leave the copy button without an `aria-label` and a `title`.

## Source

- `parts/blocks.html`: the `hasId` cell in the `isTable` block (the ID line and its 24px copy button).
- `parts/common.js`: `memberCell(name, id)`, which builds the cell from `T(name, { strong: true })` and the ID line.
- `parts/M.html` (Page 5 Member column) and `parts/R.html` (Rewards history, `who()`). The admin role word differs in the source: "· Approver" on Page 3 and in some Rewards history rows, "· Admin" in others. Owner to align.
- Contract helper: `adminV2MemberName` in `packages/contracts/src/admin-v2-shared.ts`.
