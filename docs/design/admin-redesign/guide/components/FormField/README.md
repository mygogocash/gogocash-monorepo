# FormField

A form field has a visible label above a 36px input or select, with an optional icon, a helper line and an inline button.

## When to use

- Use it for every value an admin types, picks or pastes in a form, a settings frame or a panel.
- Use the Member ID check for any member picker. It checks itself once the box holds 24 characters.
- Use the read-only look for a value the admin cannot change, such as "Given by".
- Don't use the placeholder as the label. Keep the label visible above the control.
- Don't use it for facts an admin only reads in a detail list. Use KeyValueList for those.
- Don't use it for list search. Use FilterBar.

## What you provide

- `label`: the visible text, in sentence case. Add "(optional)" only to optional fields. Required fields carry no marker.
- `value` and `placeholder`: the current value, and the hint shown while it is empty, such as "Campaign, quest or ticket".
- `select`: true for a select. It shows its current value as its only option (`field(label, value, { select: true })`).
- `readOnly`: true for a value the admin cannot change. It gets the subtle fill.
- `icon` and `iconFg`: a 20px line-icon path (calendar, clock, or a Member ID state) and its colour.
- `invalid`, `line` and `ring`: the border colour, the 1px ring and the invalid flag. The source's `badField(help)` in `parts/R.html` sets all three.
- `help`, `helpFg`, `pill`, `pillBg` and `pillFg`: the helper line under the control, and its optional pill.
- `btn` and `pick`: the text and click handler of an inline button to the right of the control. No approved field passes `btn`; the Page 3 form buttons sit at form level (see Source).
- `change`: the change handler. `mono`: true for IDs, so the value uses the monospace face.
- `flex`: the field's share of its row, such as `1 1 calc(25% - 9px)` for four fields in one row.
- Member IDs: `memberIdField(raw, change, taken)` in `parts/helpers_d.js` returns `{ check, field }`. `check.state` is one of `empty`, `typing`, `found`, `frozen`, `taken` or `unknown`.

## Anatomy and sizes

- Label: `label` (14/20, 500), 6px (`space-6`) above the control.
- Control: 36px high (`control-height`, D1 / #4348), 0 12px padding (`space-12`), 1px `line-strong` border, `radius-md` (8px), `field` fill, `ink` text in `body`. IDs use `id-body` (monospace, 14/20). A select uses 0 10px side padding, as in the source.
- Icon: 20px, 8px from the top (centred in the 36px box) and 12px from the right edge. The control gets 40px of right padding so text stops before the icon. The icon is `ink-muted` unless the state colours it.
- Read-only: `subtle` fill, same border.
- Inline button (markup only): 36px high, 0 16px padding, `line` border, `surface-raised` fill, `ink` text, 8px (`space-8`) from the control. No approved field uses it.
- Helper line: `caption` (12/16), with 6px (`space-6`) between the pill and the text. The text is `ink-muted` unless a state colours it. The pill is `caption-strong` on `radius-pill`, with 2px 8px padding, as status-language.md sets for every pill. The source's helper pill uses 1px 8px; this card uses the one pill spec.
- Settings frame: `surface`, 1px `line` border, `radius-xl` (12px), 16px padding (`space-16`), and 12px between fields (`space-12`).
- Valid: `accent` border with a 1px `accent` ring, a 20px tick icon in `accent`, and a helper line in `accent-strong`.
- Invalid: `danger` border with a 1px `danger` ring, a 20px cross icon in `danger`, and a helper line in `danger` that says what is wrong.
- Frozen: as invalid, with the crossed-wallet icon and a "Freeze" pill (`danger-soft` fill, `danger-strong` text) before the helper text.
- Typing: until a Member ID holds 24 characters, the helper line shows "N of 24 characters" in `ink-faint`, and the border does not change.

## States

- Default: empty with its placeholder, or filled.
- Read-only: `subtle` fill.
- Valid: a Member ID that matches a member. The helper reads username · country (the username is the name, D3).
- Invalid: a Member ID with no match ("No member with this ID"), a member already in the list ("username is already in the list below"), or a value longer than 24 characters ("Member IDs are 24 characters").
- Frozen: a Member ID whose wallet is frozen. The helper reads username · wallet frozen since dd/mm/yyyy · can't receive rewards.
- Typing: fewer than 24 characters.
- Focus: the shared 2px focus outline with a 2px offset.

## Do / Don't

- Do keep the label visible above the control. Don't use the placeholder as the label.
- Do say in the helper line what is allowed, such as "dd/mm/yyyy, today or later". Don't write only "Invalid".
- Do show each state in words and in its icon, not colour alone. Use "No member with this ID" with a cross.
- Do check a Member ID once it holds 24 characters. Don't show a tick before that.
- Don't add "(required)" to a label. Required fields carry no marker.

## Source

- `parts/blocks_d.html` form field markup (the `isForm` block): the label, input, icon, helper line and inline button.
- `parts/common.js` `field()`: the defaults, including the `line-strong` border and the read-only fill.
- `parts/helpers_d.js` `ID_ICON` (line 98), `memberCheck()` (line 105) and `memberIdField()` (line 115): the Member ID states.
- `parts/R.html` `rewardForm` (line 223), the Page 4 settings frame: the field order, widths, the Paid date calendar icon (`CAL`, line 220) and the Paid time clock icon (`CLOCK`, line 221).
- `parts/C.html` the Page 3 "Link MyCashback account" form (lines 401 to 405): the Send OTP and Link buttons sit after the fields as form buttons.
