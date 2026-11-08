# KeyValueList

A key-value list shows one record's details in a bordered block, with labels on the left and values on the right. In the claim's Missing conversion details block, copy buttons go only on IDs and amounts.

## When to use

Use it for the details of one record in the side panel, grouped into blocks with a card title, such as Missing conversion details and Partner's answer. Use it when a fact needs a status pill or a copy button.

Do not use it for:

- Rows of many records. Use the table (DataTable).
- A long note or a message. Write it as body text.
- Totals or counts. Use SummaryFrames.

## What you provide

- `title`: the block's card title, in sentence case.
- `parts`: one or more groups. Each has an optional `title` (bold, shown above the group) and `labelW`, the label column width. Page 5 uses 128px. The MyCashback profile on Page 3 uses 170px.
- `items`: one row per fact. Each has `label` and `value`, plus these options:
  - `mono`: for IDs, order numbers, conversion IDs and account numbers.
  - `copy` and `copyLabel` (for example "Copy order ID"): adds the copy button. Use it on IDs and amounts in the claim details, and on the email and phone in a Member block.
  - `look` (`bg` and `fg`, one token pair) and `pill`: adds a status pill after the value.
  - `pillOnly`: shows the pill with no value text.
  - `fg`: a token for the value colour, for example `accent-strong` for a withdrawable amount.

## Anatomy and sizes

- Block: 1px `line` border, `radius-xl` (12px), `surface` fill, padding 4px 16px.
- Block title: `card-title` (16/24, 700) as an `h3`, 10px above the block (`space-10`).
- Group: padding 12px top and bottom, a 6px gap inside. A 1px `line` border sits above every group after the first. The group title, if any, is `body-strong`.
- Row: label column (128px on Page 5, 170px in the MyCashback profile), value column, 28px copy column, 8px gaps, 32px minimum height, centred vertically. Rows stack 2px apart.
- Below 400px the label stacks over the value, and the value keeps its copy column, so a 170px label no longer leaves a value about 98px wide at 360px (#5707).
- Below 768px the copy column is 44px, the copy button's phone size.
- Label: `body` in `ink-muted`.
- Value: `body` in `ink`. IDs, order numbers, conversion IDs and account numbers use `id-body` (14/20, mono). Phone numbers and names are never mono.
- Copy button: 28px square, `radius-sm` (6px), transparent, 14px icon in `ink-muted`; a 44px square touch target below 768px. It has an `aria-label` and a matching `title`.
- Pill: the StatusPill spec (`caption-strong`, padding 2px 8px, `radius-pill`). The draft's detail pill uses 1px 7px. This card uses the one pill spec.
- Columns: one column in the side panel. From about 632px wide, the rows flow into two columns.
- Not in this card: the photo thumbnails for proof of purchase (the draft's `photos` option).

## States

- Plain row: a label and a value.
- Copy row: an ID or an amount, or the email or phone in a Member block, with the copy button after it.
- Pill-only row: a status pill and no value text (Partner status).
- Muted value: `ink-muted` text, such as "No proof attached".
- Accent value: `accent-strong` text for an amount the member can withdraw.

## Do / Don't

- Do put copy buttons only on IDs and amounts in the claim's Missing conversion details block. The Member block also copies its email and phone.
- Do use `id-body` for IDs, account numbers and links. Phone numbers stay in `body`.
- Do keep one label width across the blocks of one panel, so the values line up.
- Don't repeat a progress step or a pill's words in a value.

## Source

- `parts/blocks_d.html` isLines (the markup, sizes and colours).
- `parts/helpers_d.js` ln() and lines() (the row and block options).
- `parts/M.html` the "Missing conversion details", "Member" and "Partner's answer" blocks (the Page 5 content).
- `parts/C.html` the "MyCashback profile" block (line 343 onward): the two-part example with 170px labels.
