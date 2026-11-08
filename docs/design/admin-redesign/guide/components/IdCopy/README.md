# IdCopy

An ID with its copy button, in two sizes: `id` (12px) in tables under a name or brand, and `id-body` (14px) in detail lists with the copy button at the row end.

## When to use

- Order IDs, user IDs, conversion IDs and account numbers that an admin copies into a ticket, a partner tool or a reward.
- IPs and links, which also use mono with a copy button.
- Do not use it for:
  - Phone numbers. Never mono, and never IdCopy. A page that copies a phone, email or name keeps the value in body text with the 28px copy button at the row end (see DetailPanel).
  - Names, amounts and dates. Use body text, `MemberCell` for a member and `DateTimeCell` for a date and time.

## What you provide

- `id`: the ID as stored, with no spaces, for example "1234567890120001".
- `idCopyLabel` (table size): the button's accessible name, for example "Copy order ID 1234567890120001". The source builds it from the ID.
- Detail list rows, from `ln(label, value, { mono, copy })` in helpers_d.js (the Page 5 `isLines` list): `label` (for example "Order ID"), `value` (the ID), `mono` (the value in the mono font) and `copy` (the copy button).
- `copyLabel` (detail size): "Copy" plus the row label, for example "Copy order ID".

## Anatomy and sizes

Table size, `id` (12px):

- The ID uses the `id` style: 12/16, mono, `ink-muted`, `white-space: nowrap`, so it never wraps.
- The copy button is 24px square with `margin: -4px 0`, so the line stays 16px tall. It has transparent fill, `radius-sm` (6px) corners and a 14px `ink-muted` icon. Below 768px it is a 44px square touch target with no pull-up margin (#5707); the icon stays 14px.
- The ID sits under a name or brand in a table cell. The cell's lines are 2px apart (`space-2`), and the ID and button are 2px apart.

Detail size, `id-body` (14px), in the Page 5 `isLines` list:

- A detail list frame: `surface` fill, 1px `line` border, `radius-xl` (12px), 4px (`space-4`) above and below and 16px (`space-16`) at the sides.
- Each row is a grid of three columns: the label `140px`, the value `minmax(0, 1fr)`, and the copy button `28px`. Columns are 8px apart (`space-8`), and the row is at least 32px high, with its items centred vertically.
- The label is `body` in `ink-muted`. The value uses `id-body` (14/20, mono) in `ink`, with `overflow-wrap: anywhere`, so a long value wraps inside its column.
- The copy button is 28px square at the row end, with a 14px `ink-muted` icon and `radius-sm` corners. Below 768px it is a 44px square touch target, and the copy column is 44px wide to hold it (#5707).
- Below 400px the label stacks over the value, so a long label does not squeeze the value (#5707).
- The boxed "Copy" with its word (`withText`, the Withdraw panel's amount to send) is 32px tall, and 44px tall below 768px.
- Rows are 2px apart. Each part of a detail list has 12px (`space-12`) above and below its rows. Parts after the first start with a 1px `line` border above.

Both sizes:

- Icon: the copy glyph on the 24px grid, 2px stroke, round caps and joins, drawn in `currentColor`.
- The error kit's Ref row (ErrorLine, ToastStack) uses the same button at 36px, the kit's control size, named "Copy reference" and described by the Ref text (`describedBy`). Below 768px it is a 44px square touch target like the other sizes (#5707).
- Accessible name: each button has an `aria-label` and a matching `title`.
- The preview shows the table size on the left, with two order IDs, and the detail size on the right, with four ID types: order ID, user ID, conversion ID and account number.

## States

- Default: the ID and its copy button, as above.
- Long value: a detail list value wraps inside its column. A table ID never wraps.
- The copy button has no separate pressed or copied state in the source.

## Do / Don't

- Do use `id` (12px) in tables under a name or brand, and `id-body` (14px) in detail lists with the copy button at the row end.
- Do name each copy button after its ID, for example "Copy order ID", with both `aria-label` and `title`.
- Don't use IdCopy for a phone number. Phone numbers stay `body` text, never mono.
- Don't use mono for anything that is not an ID, an account number, an IP or a link.
- Don't add a copy button to a name or an email in the Missing conversion details block. That block copies IDs and amounts only (page-patterns.md).

## Source

- `parts/blocks.html`: the `hasId` line in the `isTable` block, with the `id` span and the 24px copy button with `margin: -4px 0`.
- `parts/blocks_d.html`: the `isLines` block, `ln.copy`, with the `id-body` value and the 28px copy button at the row end.
- `parts/helpers_d.js`: `ln(label, value, { mono, copy })`, which builds the detail rows.
- `parts/common.js`: the `idCopyLabel` built by `memberCell()`.
