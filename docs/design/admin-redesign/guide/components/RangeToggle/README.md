# RangeToggle

The range toggle picks a time window for a list or a chart, such as 7D, 30D, 90D or All.

## When to use

- Use it on the title row of a list or a chart, on the right, to pick the time window the rows or points cover.
- Use 7D, 30D, 90D and All for filed claims. Use 3M, 6M, 1Y and All for score history.
- Use up to six windows, and only the ones the page's board draws: page 10 (Executive overview) draws six, page 15 five (founder, 4 Nov 2026, #4350).
- Don't use it for a choice that is not a time window. Use a select for that.
- Don't add a seventh option, and don't invent a window the drafts do not show.
- Don't put it in the filter row. It sits on the title row.

## What you provide

- `options`: the windows in order, up to six, as the page's board draws them. Each one is its own label.
- `value`: the selected window. The fill, text colour, weight and shadow follow from it. A value that is not in `options` selects none, and the first option keeps the tab stop.
- `onChange(next)`: called with the window a click or a key picks. Picking the selected window again does not call it.
- `label`: the group's accessible name, "Time range" unless you pass one ("Period", "Filed in").
- Claims options: `FILED_RANGES` from `RangeToggle.tsx`, which is 7D, 30D, 90D and All (drawn in `parts/M.html`, line 286).
- Score history options: `SCORE_RANGES` from `RangeToggle.tsx`, which is 3M, 6M, 1Y and All (drawn as `RANGES` in `parts/helpers_d.js`, line 56). The default is 6M (line 57).
- A note beside the title that says the window in words, such as "Filed in the last 30 days" for claims or "Last 6 months" for score history. The note is not part of this control.

## Anatomy and sizes

- Track: `subtle` fill, 1px `line` border, `radius-md` (8px), 2px padding (`space-2`), and 2px between options (`space-2`).
- Option: 30px high, 44px minimum width, 0 10px padding, `radius-sm` (6px), no border, its label on one line. With the track's 2px padding and 1px border, one row is 36px overall, like the box beside it.
- Selected option: `surface` fill, `ink` text in `body-strong` (14/20, 700), `shadow-selected`.
- Other options: transparent fill, `ink-muted` text in `label` (14/20, 500), no shadow.
- The track sizes to its options. It sits at the right end of the title row.
- On a narrow screen the track is never wider than its column. The options that do not fit move, whole, to a second row of the same track (2px between rows), so one wrapped row adds 32px. Nothing scrolls sideways (WCAG 2.2 Reflow) and nothing is cut: at 320px, six windows take two rows in a 270px column.
- Don't put the toggle in a box that scrolls sideways.

## States

- The group is a `radiogroup` with its accessible name; each option is a `radio`.
- Selected: `aria-checked="true"`, with the `surface` fill, `ink` text, bold weight and shadow.
- Not selected: `aria-checked="false"`, with `ink-muted` text, medium weight and no shadow.
- Focus: the shared 2px focus outline with a 2px offset on each option.
- Keys: one tab stop, on the selected option. The arrow keys move and select, wrapping from the last option to the first; Home and End jump. A wrapped second row changes none of this: the keys follow the order of the options, not the rows.
- The approved drafts show no hover or pressed look for this control, so this card adds none.

## Do / Don't

- Do set `aria-checked` on every option, and show the selected one with its fill and weight, not colour alone.
- Do keep the group labelled "Time range", or name the window it picks ("Period", "Filed in").
- Do keep claims to 7D, 30D, 90D and All, and score history to 3M, 6M, 1Y and All.
- Do let it wrap on a narrow screen. Don't make it scroll sideways or shrink its options.
- Don't put the toggle in the filter row. It belongs on the title row, on the right.

## Source

- `parts/blocks.html` range group (`hasRange` block, lines 16–22): the track, the options and the selected look.
- `parts/M.html` `FILED_RANGES` (line 286) and the claims list's `ranges` (line 294): the claims windows and the selected look.
- `parts/helpers_d.js` `RANGES` (line 56) and the score history chart: the score windows and the default.
