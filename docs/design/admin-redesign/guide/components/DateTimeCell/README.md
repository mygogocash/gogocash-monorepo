# DateTimeCell

The date and time for admin tables and running text: the date over the time in a table, and one `dd/mm/yyyy · hh:mm` line everywhere else.

## When to use

- A date and time column in a table, such as Filed on the Claims table or Paid date on the Rewards history.
- A date and time inside a sentence, such as "Submitted by ploy.k · 13/10/2026 · 10:20" in an activity line or a side panel header.
- Do not use it for:
  - A date with no time. Write the date alone in body text, as in "Birth date 12/05/1994".
  - A reference number, even one that starts with a date. It is an ID, so use IdCopy.

## What you provide

- `date`: the date as `dd/mm/yyyy`, for example "14/10/2026".
- `time`: the time as 24-hour `hh:mm`, for example "20:41". In a table, pass the date and the time as `T(date, { sub: time })`. The time stays on the cell's second line, as it does in `when(date, time)` on the Rewards board.
- Running text: one string with the date and time joined by a middle dot, for example "Filed 14/10/2026 · 20:41".
- In code (`ui/DateTimeCell.tsx`): `value` and `variant`. `cell` (the default) is the table form, `line` the running text form, and `stack` the Withdraw board's form: the time under the date in `body` `ink-faint`, with no gap.
- `seconds`: the time to the second (`20:41:07`) in every form. Off by default, so a list shows `hh:mm`. Turn it on only on a page that needs the second, such as an audit row, and then on every row of that page.
- The time is on the viewer's own clock. The page header's zone note (`PageHeader` `timeZoneNote="viewer"`) names that clock once; no cell repeats it.

## Anatomy and sizes

- Table form: two lines in a column with 2px (`space-2`) between them.
- Line 1, the date: `body` (14/20, 400) in `ink`.
- Line 2, the time: `caption` (12/16) in `ink-faint`.
- Running text: `body` (14/20) on one line, written `dd/mm/yyyy · hh:mm`, with one space on each side of the middle dot.
- Side panel header: the same one-line form in `caption` (12/16) in `ink-faint`, under the record title.
- Digits use tabular figures, so the dates and times line up down a column.
- The cell takes its width from the table's grid and has `min-width: 0`.
- The preview shows the table form beside the running text form.

## States

- Table form: date over time, as above.
- Running text form: one line, as above.
- A paid date and time later than now shows a Scheduled pill under the amount in that row. The pill sits with the amount, not in this cell (see status-language.md).

## Do / Don't

- Do put the date on line 1 and the time on line 2, in `caption` and `ink-faint`, inside tables.
- Do write `dd/mm/yyyy · hh:mm` on one line in running text, with the day first and 24-hour times such as 20:41.
- Don't join the date and time with a middle dot inside a table cell. Pass the time as `sub`, so it sits on the second line.
- Don't use mono for a date or a time. Mono is for IDs, account numbers, IPs and links only.
- Don't change the format. Month names, other separators or a 12-hour clock are not used.
- Don't show seconds in a list. Only an audit row asks for them, through `seconds`.
- Don't write "(Bangkok time)" after a cell. The page header's one zone note names the clock.

## Source

- `parts/R.html`: `when(date, time)` in the Rewards history, for the Paid date column.
- `parts/M.html`: the Filed column on Page 5, with `Object.assign(T(c.filed[0]), { hasSub: true, sub: c.filed[1] })`.
- `parts/common.js`: `T(date, { sub: time })` keeps the time on the cell's second line. The one-line merge was removed.
