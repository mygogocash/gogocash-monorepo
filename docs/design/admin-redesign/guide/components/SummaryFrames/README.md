# SummaryFrames

Summary frames give the totals above a list: two big frames with a composition bar, then one toggle frame per state that filters the list below.

## When to use

Use summary frames at the top of a list page, above the filter row. Use them for totals and for the count of each state, so the admin reads the state counts before the rows.

Do not use them for:

- The facts of one record. Use KeyValueList.
- A trend or a chart with axes. The composition bar is the only chart here.

## What you provide

- `totals`: two big frames. Each has `label`, `value` (the number), `unit` (for example "claims"), `sub` (the breakdown, on one line), `barLabel` (the text a screen reader reads for the bar) and `segments`: a list of `width` (a percentage) and `color` (a `chart-*` token).
- `types`: one small frame per state, in the flow order To send, Submitted, Approved, Paid, Rejected. Each has `label`, `color` (a `chart-*` token), `value`, `unit` ("claim" for 1, "claims" otherwise), `sub`, `pressed` (`"true"` or `"false"`) and `aria` (what a press does, set as the button's `title`).
- `pct` (optional): a share percent, shown in `caption` and `ink-muted` at the right of the label line. Page 5 leaves it empty. Page 4 fills it.
- Page 4 uses the same frames with THB values: two totals ("Given in October 2026" and "Given in 2026") and one small frame per reward type (Prize, Giveaway, Compensation). Its small frames show "N rewards this month" as the `sub` and fill `pct`.

## Anatomy and sizes

- Row 1, big frames: two per row at 900px, columns `minmax(300px, 1fr)`, 16px apart (`space-16`). Frames in a row share one height.
- Big frame: padding 20px 24px (`space-20`, `space-24`), 1px `line` border, `radius-2xl` (14px), `surface` fill. 6px between the label and the number line (`space-6`).
- Big frame label: `body` in `ink-muted`.
- Big frame number line: `stat-large` (28/36, 700), then the unit in `body` and `ink-muted`, then the breakdown in `caption` and `ink-faint`. The line wraps only when it is full.
- Composition bar: 8px tall, `radius-pill`, 16px below the number line (6px gap plus 10px margin-top, `space-10`). Segments sit 2px apart, are filled with `chart-*` tokens, and are sized by their share.
- Row 2, small frames: columns `minmax(180px, 1fr)` on Page 5, 16px apart (`space-16`). Five across need about 964px, so at 900px four sit in the first row and the fifth wraps to a second row. Page 4 uses the default `minmax(220px, 1fr)`.
- Small frame: padding 16px 20px (`space-16`, `space-20`), 12px between the swatch and the text (`space-12`), 1px `line` border, `radius-2xl`, `surface` fill. Equal height in the row.
- Swatch: 10px square, 3px radius (no token), `chart-*` fill, 5px below the top edge so it sits on the label line.
- Small frame label: `body` in `ink-muted`, with `pct` at its right when filled. Number: `stat` (20/28, 700). The unit sits on the number's line: `body` in `ink-muted`.
- Breakdown: `caption` in `ink-faint`. It follows the unit when there is room, otherwise it wraps below the number. A date and time in the breakdown stays on one line (`white-space: nowrap`), as in "oldest filed 12/10/2026 · 21:33".
- Pressed: 1px `accent` border, a 1px `accent` ring (`0 0 0 1px`), and an `accent-tint` fill.

## States

- Default: no small frame is pressed. The list shows every open claim.
- Pressed: one small frame has `aria-pressed="true"`. Its `title` becomes "Show all open claims", and its visible name does not change. Pressing it again clears the filter.
- Big frames have no interactive state, except on Page 2 (Withdraw): there every frame opens its filtered view, so the whole frame is one button (`open`: its label is the accessible name and the title), with no action button and no pressed state. A big frame may carry one caption line under its number line instead of a bar (`foot`, e.g. "Oldest waiting since 12/10/2026 · 21:33").

## Do / Don't

- Do put the summary above the filter row and the list, so the totals read first.
- Do keep the frames in a row at one height.
- Do use `chart-*` tokens for swatches and bars only. The words carry the state.
- Don't use a `chart-*` colour for text.
- Don't show a zero-state frame as the main view. Fill drafts with sample data shaped like the real fields.

## Source

- `parts/blocks_d.html` isShare (frame markup, sizes and colours).
- `parts/M.html` summary, SW and `typeCols` (the Page 5 numbers, state colours and the `minmax(180px, 1fr)` columns).
- `parts/R.html` summary (the Page 4 totals and reward types; no `typeCols`, so the default `minmax(220px, 1fr)` from `parts/common.js` applies).
- `design-system/project/page-patterns.md` (the list page: summary frames, then the filter row).
