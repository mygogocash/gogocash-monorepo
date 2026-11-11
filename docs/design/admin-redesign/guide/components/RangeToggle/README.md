# RangeToggle

The range toggle picks a time window for a list or a chart, such as 7D, 30D, 90D or All, This month or Last month, or a custom range of days.

## When to use

- Use it on the title row of a list or a chart, on the right, to pick the time window the rows or points cover.
- Use 7D, 30D, 90D and All for filed claims. Use 3M, 6M, 1Y and All for score history.
- Use up to six windows, and only the ones the page's board draws: page 10 (Executive overview) draws six, page 15 five (founder, 4 Nov 2026, #4350).
- Use This month and Last month (`MONTH_PERIODS`) for calendar months, after the day windows, as pages 10 and 15 draw them.
- Add the custom range only where the page needs a free range of days (pages 10 and 15). It is a button after the track, not a seventh option.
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
- Month options: `MONTH_PERIODS` from `RangeToggle.tsx`, which is This month and Last month. `monthPeriodDays(period, now)` gives each one's first and last day on Bangkok's calendar as `YYYY-MM-DD`, both included, for the API's `custom:<from>:<to>`: This month is Bangkok's 1st up to Bangkok's today, Last month the whole Bangkok month before. A Bangkok month stays a Bangkok month on every viewer's clock: at 00:30 on 1 November in Bangkok, This month is 01/11 even where the viewer's clock still says 31 October. Fix `now` once when the page opens, so one visit keeps asking for the same days.
- `custom` (optional): `{ value, onChange }` for a custom range. `value` is the range in use as `{ from, to }` Bangkok days, or null while a window is picked. While it is set, no window is checked, and picking any window, even the one picked before, calls `onChange` (the page then clears its range). `custom.onChange(days)` is called once, with checked days, when the admin applies them.
- `checkCustomRange(from, to, unreadable?)` checks a range on its own: two days written exactly `YYYY-MM-DD` (never trimmed; years from 0100), judged as Bangkok days on no viewer's calendar, and none before `CUSTOM_RANGE_FLOOR` (01/01/2000). `unreadable` marks a box the browser could not read. `periodDaysWords(days)` says a range: "01/10/2026 to 15/10/2026", or "01/11/2026" for one day.
- A note beside the title that says the window in words, such as "Filed in the last 30 days" for claims or "Last 6 months" for score history. The note is not part of this control.

## Anatomy and sizes

- Track: `subtle` fill, 1px `line` border, `radius-md` (8px), 2px padding (`space-2`), and 2px between options (`space-2`).
- Option: 30px high, 44px minimum width, 0 10px padding, `radius-sm` (6px), no border, its label on one line. With the track's 2px padding and 1px border, one row is 36px overall, like the box beside it.
- Selected option: `surface` fill, `ink` text in `body-strong` (14/20, 700), `shadow-selected`.
- Other options: transparent fill, `ink-muted` text in `label` (14/20, 500), no shadow.
- The track sizes to its options. It sits at the right end of the title row.
- On a narrow screen the track is never wider than its column. The options that do not fit move, whole, to a second row of the same track (2px between rows), so one wrapped row adds 32px. Nothing scrolls sideways (WCAG 2.2 Reflow) and nothing is cut: at 320px, six windows take two rows in a 270px column.
- Don't put the toggle in a box that scrolls sideways.
- Custom range button: the secondary Button at header size (36px) with the 16px `calendar` icon, 8px after the track. It reads "Custom range", or the days in use ("01/10/2026 to 15/10/2026"), with the accessible name "Custom range, 01/10/2026 to 15/10/2026".
- Custom range boxes: on their own row under the track, 12px apart: From and To, FormField date boxes (36px, 160px wide), then Apply (primary) and Cancel (secondary), both 36px. A refusal is one line in `body` and `danger` under them.
- The date boxes are the browser's own, so their day order follows the browser's language (dd/mm/yyyy in English (UK), mm/dd/yyyy in English (US)), as in the other redesign date boxes. The button always says the days as dd/mm/yyyy.

## States

- The group is a `radiogroup` with its accessible name; each option is a `radio`.
- Selected: `aria-checked="true"`, with the `surface` fill, `ink` text, bold weight and shadow.
- Not selected: `aria-checked="false"`, with `ink-muted` text, medium weight and no shadow.
- Focus: the shared 2px focus outline with a 2px offset on each option.
- Keys: one tab stop, on the selected option. The arrow keys move and select, wrapping from the last option to the first; Home and End jump. A wrapped second row changes none of this: the keys follow the order of the options, not the rows.
- Custom range in use: every option is `aria-checked="false"` and the first one keeps the tab stop.
- Custom range button: `aria-expanded` says whether the boxes are open, and `aria-controls` names them only while they are. Opening puts focus in From, on the range in use or empty.
- Tab moves from From to To, then Apply and Cancel; only Escape closes the boxes. Enter on Apply applies and Enter on Cancel cancels; Enter in a box applies.
- Bounds: both boxes set `min` to 01/01/2000 (`CUSTOM_RANGE_FLOOR`), and To sets `min` to From once From is on or after it, so the pickers offer no earlier day. The floor lies before any GoGoCash numbers and catches a year typed short: Chrome reads 15/10/202 as the whole day 0202-10-15. There is no future cap: the dashboard API takes any later day.
- Apply, or Enter in a box, checks the range, From first:
  - A box the browser could not read is refused with "Choose a date that exists.", whether the day is half typed or does not exist (31/02/2026). The box keeps the typed digits on screen but reports no value.
  - An empty box: "A custom range needs both dates."
  - A day that is not a real `YYYY-MM-DD` day: "Choose a date that exists."
  - A day before 01/01/2000: "Choose a date on or after 01/01/2000."
  - A last day before the first: "The period cannot end before it starts." One day is a range.
- A refusal is a `role="alert"` line, tied to the box to fix by `aria-describedby`. That box is marked invalid and then takes focus. Changing either day takes the refusal away. Nothing is applied until the range passes.
- Apply with a good range, Cancel, Escape (in the boxes or on the button, inside a Dialog too, where the next Escape closes the dialog), or the button again closes the boxes. Focus goes back to the button once it says the result, so a screen reader reads the applied days. Cancel and Escape keep the range in use and drop what was typed. Picking a window closes the boxes and drops what was typed too.
- Hover and press follow the Motion card (#5709): the selected fill eases on the small spring, and a press scales to 98%. The selected shadow snaps. This card does not add a sliding thumb.

## Do / Don't

- Do set `aria-checked` on every option, and show the selected one with its fill and weight, not colour alone.
- Do keep the group labelled "Time range", or name the window it picks ("Period", "Filed in").
- Do keep claims to 7D, 30D, 90D and All, and score history to 3M, 6M, 1Y and All.
- Do let it wrap on a narrow screen. Don't make it scroll sideways or shrink its options.
- Do read This month, Last month and a custom range as Bangkok days, through `monthPeriodDays`. Don't build them from the viewer's clock (`getMonth()`, `toISOString()`).
- Don't apply a custom range that ends before it starts: the dashboard API reads one as its 30-day default without saying so.
- Don't put the toggle in the filter row. It belongs on the title row, on the right.

## Source

- `parts/blocks.html` range group (`hasRange` block, lines 16–22): the track, the options and the selected look.
- `parts/M.html` `FILED_RANGES` (line 286) and the claims list's `ranges` (line 294): the claims windows and the selected look.
- `parts/helpers_d.js` `RANGES` (line 56) and the score history chart: the score windows and the default.
- Canvas boards `Exec.dc.html` (page 10) and `CashFlow.dc.html` (page 15): 7D, 30D, 90D, This month and Last month on one track. Page 10 adds All (Ready check, 1 Nov 2026, #4274). No board draws the custom range's boxes; they are built from the FormField and Button cards (#4350).
