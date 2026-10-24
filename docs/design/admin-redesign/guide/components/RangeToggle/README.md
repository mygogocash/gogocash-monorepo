# RangeToggle

The range toggle picks a time window for a list or a chart, such as 7D, 30D, 90D or All.

## When to use

- Use it on the title row of a list or a chart, on the right, to pick the time window the rows or points cover.
- Use 7D, 30D, 90D and All for filed claims. Use 3M, 6M, 1Y and All for score history.
- Don't use it for a choice that is not a time window. Use a select for that.
- Don't add a fifth option, and don't invent a window the drafts do not show.
- Don't put it in the filter row. It sits on the title row.

## What you provide

- `ranges`: the options in order, each `{ label, on, pick }`. `on` marks the selected option. The fill, text colour, weight and shadow follow from `on`.
- Claims options: `FILED_RANGES` in `parts/M.html` (line 286), which is 7D, 30D, 90D and All.
- Score history options: `RANGES` in `parts/helpers_d.js` (line 56), which is 3M, 6M, 1Y and All. The default is 6M (line 57).
- The group's accessible name: "Time range".
- A note beside the title that says the window in words, such as "Filed in the last 30 days" for claims or "Last 6 months" for score history. The note is not part of this control.

## Anatomy and sizes

- Track: `subtle` fill, 1px `line` border, `radius-md` (8px), 2px padding (`space-2`), and 2px between options (`space-2`).
- Option: 28px high, 44px minimum width, 0 10px padding, `radius-sm` (6px), no border.
- Selected option: `surface` fill, `ink` text in `body-strong` (14/20, 700), `shadow-selected`.
- Other options: transparent fill, `ink-muted` text in `label` (14/20, 500), no shadow.
- The track sizes to its options. It sits at the right end of the title row.

## States

- Selected: `aria-pressed="true"`, with the `surface` fill, `ink` text, bold weight and shadow.
- Not selected: `aria-pressed="false"`, with `ink-muted` text, medium weight and no shadow.
- Focus: the shared 2px focus outline with a 2px offset on each option.
- The approved drafts show no hover or pressed look for this control, so this card adds none.

## Do / Don't

- Do set `aria-pressed` on every option, and show the selected one with its fill and weight, not colour alone.
- Do keep the group labelled "Time range".
- Do keep claims to 7D, 30D, 90D and All, and score history to 3M, 6M, 1Y and All.
- Don't put the toggle in the filter row. It belongs on the title row, on the right.

## Source

- `parts/blocks.html` range group (`hasRange` block, lines 16–22): the track, the options and the selected look.
- `parts/M.html` `FILED_RANGES` (line 286) and the claims list's `ranges` (line 294): the claims windows and the selected look.
- `parts/helpers_d.js` `RANGES` (line 56) and the score history chart: the score windows and the default.
