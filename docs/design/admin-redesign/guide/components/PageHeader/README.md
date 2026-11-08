# PageHeader

The header at the top of an admin list page: a tinted icon tile, the page title with its Sample data chip, a short subtitle, and a hairline.

## When to use

- Once per list page, directly below the AdminShell breadcrumb bar and above the summary frames. Pages 4 and 5 are the approved examples.
- Not for a record page. The Page 3 member profile has its own record header, with an avatar, "Edit member" and "More actions".
- Not for a side panel. The DetailPanel has its own header with the title, status pill and Filed line.
- Not for a block or card title. Those use `card-title`.

## What you provide

- `title`: the page name in sentence case, for example "Missing conversions". It is the H1.
- `subtitle`: a short subtitle of one or two lines (up to three short sentences) that states the page's rule. The Missing conversions subtitle is the example: "Members' claims for purchases that never tracked. Send each one to the partner. The member is paid only after the partner pays GoGoCash for the order."
- `icon`: the page's icon path on a 24-unit grid.
- `tile`: a soft fill and its matching ink from the same family. Missing conversions uses `warning-soft` with `warning`. Rewards and compensation uses `plus-soft` with `plus`.
- `sample`: `true` on every mocked page. It adds the dashed Sample data chip after the title.
- `timeZoneNote`: on a page that shows times, the clock those times are printed on. It adds one zone note under the subtitle, and no row repeats it.
  - `"viewer"` for a page whose times come from `DateTimeCell` or `formatDateTimeLine`, which print the viewer's own clock. The note reads "Times in Bangkok time" when the viewer's clock is Bangkok's (UTC+7), and otherwise names the viewer's zone, for example "Times in your device's time zone (Asia/Manila)".
  - `"bangkok"` for a page whose times are all on the Bangkok clock (Executive overview, Platform activity). The note always reads "Times in Bangkok time".
  - A header that is not `PageHeader` (the Withdraw heads) uses `<TimeZoneNote clock="viewer" />` for the same line.

## Anatomy and sizes

- Header block: flex, wrapping, `flex-start` alignment, 12px gap, 16px padding below, and a 1px `line` bottom border. The border is the hairline.
- Icon tile: 40 × 40, `flex: 0 0 40px`, `radius-lg`, soft fill and matching ink. The icon is 20px with a 1.75 stroke, centred. The tile is `aria-hidden`.
- Text column: `flex: 1 1 360px`, 2px gap, `min-width: 0`.
- Title row: wrapping, centred, 8px gap.
- Title: `page-title` (28/36, 700), margin 0. One per page.
- Sample data chip: `caption` (12/16) in `ink-muted`, 1px dashed `line-strong` border, `radius-pill`, padding 2px 10px.
- Subtitle: `body` (14/20) in `ink-muted`, up to three short sentences.
- Zone note (only with `timeZoneNote`): one line in `caption` (12/16) in `ink-faint`, directly under the subtitle, in the same text column.
- On the page, the first summary frame sits 20px below the hairline.

## States

- One state. The Sample data chip shows on every mocked page and is removed when a page holds live data.

## Do / Don't

- Do keep the subtitle to one or two lines that state the page's rule.
- Do use sentence case in the title: "Rewards and compensation", never Title Case.
- Do pair the soft tile fill with its own ink, for example `warning-soft` with `warning`. Never mix families.
- Do add the zone note once on a page that shows times, with the clock its cells really use. Never claim Bangkok time over cells on the viewer's clock by hand.
- Don't add buttons, filters or any other line of meta to the header. It holds the tile, title, chip, subtitle and, on a page that shows times, the one zone note.
- Don't show the Sample data chip on live data. It is for mocks only.

## Source

- `parts/M.html`: the header block at the top of the main panel, with the warning tile for Missing conversions.
- `parts/R.html`: the same header block, with the plus tile for Rewards and compensation.
- `parts/C.html`: the record header on the member profile. It is not this card; it is listed so the difference is clear.
