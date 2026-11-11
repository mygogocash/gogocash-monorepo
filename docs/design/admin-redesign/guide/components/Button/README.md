# Button

Buttons name the result of an action in five looks: primary, secondary, danger, disabled and text.

## When to use

- Use a button for any action an admin takes on a page or in a panel, such as review, give, clear, freeze or remove.
- Pair one primary button with one secondary button, as in "Review reward" and "Clear".
- Size is 36px for every boxed button (forms, filter rows, page and section header actions, table rows, pagers, block-head and attention rows). Icon tiles keep their own size (D1 / #4348).
- Gate a one-way action with its tick box (or a typed confirmation), and keep the button disabled until then. Don't add a separate confirm dialog.

## What you provide

- `text`: the label, a sentence-case phrase that names the result, such as "Review reward" or "Give 2 rewards". Never "Submit" or "OK".
- `primary`: true for the primary look, false for the secondary look (`Bt(text, primary)` in `parts/common.js`, `form(title, fields, { primary: false })` in `parts/C.html`).
- `danger`: true for the filled danger look (`form(title, fields, { danger: true })`, as in "Freeze wallet").
- `formDisabled` and `formCursor`: set the disabled primary. The source uses `formDisabled: !canReview` and `formCursor: 'not-allowed'`.
- `formPick` and `formPick2`: the click handlers for the primary and the second button.
- `aria-label` and `title`: both required on every icon-only button, with the same words, such as "Copy user ID of somchai.p".
- `icon`: a 24 by 24 line-icon path for icon-only buttons.

## Anatomy and sizes

- Form size: 36px high (`control-height`), 0 16px padding (`space-16`), 1px border, `radius-md` (8px), `label` text (14/20, 500).
- Table size: 36px high (`control-height-sm`, same as form after D1), 0 12px padding (`space-12`), `radius-md`, `label` text. Used in table rows, pagers, block-head actions and attention rows.
- Header action: 36px high, 0 14px padding, the secondary look (1px `line` border, `surface-raised` fill, `ink` text, weight 500). "Edit member" is the example.
- Danger outline, edit row: 36px high, 0 12px padding, `radius-md`, `danger` text on `surface-raised`, weight 500. Its border is `danger` mixed 30% into `surface`, because the source's light red line has no token yet. Replace it with a `danger-line` token once one is added to tokens.json and tokens.css.
- Text button: no border and no fill.
  - Accent text button ("View all", "+ Add …"): `accent` text, 4px 0 padding. "View all" has weight 500 and a 16px chevron after its text, with a 2px gap. "+ Add …" has weight 700.
  - Danger text button ("Delete personal data"): `danger` text, weight 500, no padding.
- Icon only, copy: 28px square, `radius-sm` (6px), 14px icon, `ink-muted`, no border.
- Icon only, action or close: 36px square, `radius-md`, 18px icon. The More actions button has a `line` border and `surface-raised` fill, and its dots use a 2.5px stroke, as in the source. The close button has no border and uses `ink-muted`.
- Icon only, remove in a review card: 32px square, `radius-md`, 16px icon, transparent with `ink-muted`, no border. Its label names the member, such as "Remove somchai.p from the list".
- Gap between buttons: `space-8` (8px). Gap between an icon and its text: `space-6` (6px).
- Primary: `accent` fill and border, `on-accent` text.
- Secondary: `surface-raised` fill, 1px `line` border, `ink` text.
- Danger: `danger` fill and border, `on-accent` text.
- Disabled primary: `ink-disabled` fill and border, `on-accent` text.

## States

- Default: the looks and sizes above.
- Disabled: primary only. Set the `disabled` attribute and the `not-allowed` cursor, and keep the `ink-disabled` fill.
- Focus: a 2px `focus` outline with a 2px offset on every button. This comes from the shared focus rule.
- Hover and press follow the Motion card (#5709): the fill eases, and a press scales to 98% without moving the layout. This card does not add a second colour.

## Do / Don't

- Do name the result in sentence case: "Review reward", "Give 2 rewards". Don't use "Submit", "OK" or Title Case.
- Do give every icon-only button an `aria-label` and a matching `title`.
- Do show a disabled primary with `ink-disabled` and the `not-allowed` cursor. Don't fade the accent to look disabled.
- Do keep a one-way button disabled until its tick box is ticked, and put the warning beside the box. Don't put the warning on the button.
- Don't use emoji in a button label.

## Source

- `parts/blocks_d.html` form buttons (lines 343 to 346): the form sizes, the secondary and disabled primary looks.
- `parts/blocks_d.html` Remove button in the edit row (line 536): the danger outline.
- `parts/blocks_d.html` "+ Add" text button (line 548), with its labels in `parts/C.html` ("+ Add email", line 418): the 700-weight accent text button.
- `parts/C.html` "View all" button (lines 73 to 76): the accent text button with its chevron.
- `parts/A.html` "Delete personal data" (line 97): the danger text button.
- `parts/blocks.html` `isBtn` table buttons (the `isBtn` block): the table-row size, drawn there at 32px; 36px in the kit since D1.
- `parts/common.js` `Bt()` and `parts/C.html` `form()` (line 251): the primary, secondary and danger looks.
- `parts/A.html` "Edit member" (line 41), `parts/B.html` (line 72) and `parts/C.html` (lines 41 and 191): the 36px header actions.
- `parts/M.html` Close claim (line 50) and `parts/A.html` More actions (lines 42 to 44): the icon-only buttons.
- `parts/blocks_d.html` review-card remove button (line 454): the 32px icon-only remove.
