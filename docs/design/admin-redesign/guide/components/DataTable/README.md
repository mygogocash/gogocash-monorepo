# DataTable

The list table for admin pages: a header row, rows of stacked cells, a selected row, a frame that scrolls sideways and the pager under it.

## When to use

- Any list of records an admin scans and acts on, such as claims, rewards or withdrawals.
- Under the page's list title, count chip and filter row. Those sit in the page, not in this card.
- Do not use it for:
  - One record's details. Use a detail list (label and value rows) in the side panel.
  - Counts and totals. Use the summary frames.

## What you provide

- `title`: the list name, used as the table's accessible name (for example "Claims").
- `minW`, `cols`, `head`: the minimum width, the column tracks and the header labels. Page 5 uses `1000px`, `96px 204px minmax(0, 1.4fr) 110px minmax(0, 1fr) 84px` and "Filed", "Member", "Brand and order", "Sale amount", "Status", then an empty last header.
- `rows`: one entry per record, each with `bg` (`accent-tint` when selected or just given, otherwise transparent) and `cells`.
- Each cell comes from one helper:
  - `T(text, { strong, sub })`: text, bold for `strong`, with an optional caption line under it (`sub`). A date and time column passes `T(date, { sub: time })`, so the time sits on the second line (Rewards builds the same cell with `when(date, time)`).
  - `memberCell(name, id)`: a member, see MemberCell.
  - `hasId`, `id`, `idCopyLabel` on a text cell: an ID with its copy button, see IdCopy.
  - `P(text, look, sub)`: a status pill with an optional caption line under it.
  - `Bt(text, primary)`: a row action, `Review` or `View`.
  - `hasFoot`, `foot`: a tracking note in caption text.
- Pager: `hasPager`, `pagerText` ("Showing 1 to 10 of 32 results"), `pagerPages` ("of 4") and `pagerSize` ("10").

## Anatomy and sizes

- Frame: `overflow-x: auto`, 1px `line` border, `radius-xl` (12px), `surface` fill. The table inside has a 1000px minimum width on the page, so it scrolls sideways within the frame. The frame keeps the table from pushing the page sideways.
- Header row: `subtle` fill, 36px high (`space-10` above and below, `space-16` at the sides), `caption-strong` text in `ink-faint`.
- Body rows: `space-12` above and below, `space-16` at the sides, a 1px `line` top border. Cells align to the top. The fill is `transparent`, or `accent-tint` for the selected row or a row just given.
- Columns: 12px apart (`space-12`). On Page 5: Filed 96px, Member 204px, Brand and order `minmax(0, 1.4fr)`, Sale amount 110px, Status `minmax(0, 1fr)`, action 84px.
- Cell stack: a column with 2px (`space-2`) between lines and `min-width: 0`.
- Text lines: `body` (14/20) for dates and plain values. `body-strong` (14/20, 700) for names, brands and amounts. `caption` (12/16) in `ink-faint` for times, the line under a brand or status, and tracking notes.
- IDs: `id` (12/16, mono) in `ink-muted`, `white-space: nowrap`, with a 24px copy button and `margin: -4px 0`, so the line stays 16px tall.
- Status pill: `caption-strong` (12/16, 500), 2px 8px padding, `radius-pill`. Colours come from status-language.md. The caption line under a pill is optional.
- Row action: 36px high (`control-height-sm`, D1 / #4348), 12px side padding, `radius-md` (8px), `label` text. Primary: `accent` fill with `on-accent` text. Secondary: `surface-raised` fill, 1px `line` border, `ink` text.
- Pager: 10px (`space-10`) under the frame. Controls are 32px high with `radius-md` and a 1px `line` border. The "Show" select sits first. Items are 16px apart across a row and 8px apart when the row wraps. The page number box is at least 32px wide. Previous and Next use body weight (400); only row actions use weight 500.
- The preview shows 3 of the 10 rows, narrowed to 898px so the actions stay in view. The page table keeps its 1000px minimum.

## States

- Default row: transparent, with a hairline above.
- Selected row: `accent-tint` fill. It is the record open in the side panel, and it keeps its row action.
- Just given: the rows from the last give keep the `accent-tint` fill at the top of the Given rewards history on Rewards and compensation. No side panel is open, and the fill is the only mark.
- Row action: "Review" (primary) for a record waiting on the admin, "View" (secondary) for the rest.
- Tracking note: a caption line under the order ID, such as "*Shop Now link failed" or "*No tracking found". It is never a pill.
- Status with a caption: "Submitted" with the submit date under the pill.

## Do / Don't

- Do put the date over the time in the first column, and the member cell (MemberCell) in the second.
- Do give every status a pill that states its state in words, using the pairs in status-language.md.
- Do write headers in sentence case: "Brand and order", "Sale amount".
- Don't squeeze the columns below the 1000px width or hide columns to fit. Let the frame scroll sideways.
- Don't add a notice that repeats the status, date or amount a row already shows.
- Don't join a date and time with " · " in a table cell. Pass the time as `sub`, so it sits on its own line.

## Source

- `parts/blocks.html`: the `isTable` block, with its `hasPager` pager, `hasId` cells and `hasFoot` notes.
- `parts/M.html`: the Claims table on Page 5 (`table()`, `pager()`, `row()`, `brandCell()`, `statusCell()`, `actionCell()`), with the Filed, Member, Brand and order, Sale amount, Status and action columns.
- `parts/R.html`: the `when()` helper and the Given rewards rows, tinted when `r[10]` is true.
- `parts/common.js`: the cell helpers `T()`, `P()`, `Bt()` and `memberCell()`.
