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

- Frame: `overflow-x: auto`, 1px `line` border, `radius-xl` (12px), `surface` fill. The table inside has a 1000px minimum width on the page, so it scrolls sideways within the frame. The frame keeps the table from pushing the page sideways. While it scrolls, the frame is a scroll region with edge fades (see below).
- Header row: `subtle` fill, 36px high (`space-10` above and below, `space-16` at the sides), `caption-strong` text in `ink-faint`.
- Body rows: `space-12` above and below, `space-16` at the sides, a 1px `line` top border. Cells align to the top. The fill is `transparent`, or `accent-tint` for the selected row or a row just given.
- Columns: 12px apart (`space-12`). On Page 5: Filed 96px, Member 204px, Brand and order `minmax(0, 1.4fr)`, Sale amount 110px, Status `minmax(0, 1fr)`, action 84px.
- Cell stack: a column with 2px (`space-2`) between lines and `min-width: 0`.
- Text lines: `body` (14/20) for dates and plain values. `body-strong` (14/20, 700) for names, brands and amounts. `caption` (12/16) in `ink-faint` for times, the line under a brand or status, and tracking notes.
- IDs: `id` (12/16, mono) in `ink-muted`, `white-space: nowrap`, with a 24px copy button and `margin: -4px 0`, so the line stays 16px tall.
- Status pill: `caption-strong` (12/16, 500), 2px 8px padding, `radius-pill`. Colours come from status-language.md. The caption line under a pill is optional.
- Row action: 36px high (`control-height-sm`, D1 / #4348), 12px side padding, `radius-md` (8px), `label` text. Primary: `accent` fill with `on-accent` text. Secondary: `surface-raised` fill, 1px `line` border, `ink` text.
- Pager: 10px (`space-10`) under the frame. Controls are 36px high (`control-height-sm`, D1) with `radius-md` and a 1px `line` border. The "Show" select sits first. Items are 16px apart across a row and 8px apart when the row wraps. The page number box is at least 32px wide. Previous and Next use body weight (400); only row actions use weight 500.
- The preview shows 3 of the 10 rows, narrowed to 898px so the actions stay in view. The page table keeps its 1000px minimum.

## States

- Default row: transparent, with a hairline above.
- Selected row: `accent-tint` fill. It is the record open in the side panel, and it keeps its row action.
- Just given: the rows from the last give keep the `accent-tint` fill at the top of the Given rewards history on Rewards and compensation. No side panel is open, and the fill is the only mark.
- Row action: "Review" (primary) for a record waiting on the admin, "View" (secondary) for the rest.
- Tracking note: a caption line under the order ID, such as "*Shop Now link failed" or "*No tracking found". It is never a pill.
- Status with a caption: "Submitted" with the submit date under the pill.

## Scroll region (#5705)

Every table gets this from the kit; a page passes nothing.

- **Only while it scrolls.** When the table is wider than its frame (its minimum width is more than the frame's visible width, by more than 1px), the frame becomes a region named "<title>, scrolls sideways", for example "Claims, scrolls sideways", and a tab stop of its own. A table that fits gets no region, no tab stop, no label and no fade. The server and the first paint draw a table that fits; the browser measures the frame straight after, again after every render, on every scroll, and whenever the frame or the table is resized (a window turned, zoomed or resized).
- **Keyboard.** Tab reaches the frame before the controls in its rows, so a table whose cells hold no control can still be scrolled. With the frame focused, ArrowLeft and ArrowRight move 40px and Home and End go to the first and last column. The frame takes these keys only on itself, with no modifier, and only while it scrolls: a control in a row keeps its own keys, Alt+ArrowLeft stays the browser's Back, and every other key goes to the page. The jump is instant, never smooth, so reduced motion needs nothing.
- **Edge fade.** Each side that is cut off shows a 32px fade from the frame's own `surface` to transparent: only the right at the start, both part way, only the left at the end. Half a pixel short of an end (a zoomed window) counts as the end. The fade uses the frame's own fill token, so it matches the frame in light and dark. It stays on its edge of the visible frame while the table scrolls under it, covers the table's full height, is hidden from screen readers and lets clicks through. Nothing moves.
- **Focus ring.** The focused frame shows the `focus` ring 2px outside its border, where no fade covers it. On the board with the pager inside (Withdraw), the card draws the ring for the columns' region; the pager stays out of the region and out of the fades.
- **Focus is never lost.** If the table comes to fit while the frame holds focus (a wider window), the frame stays focusable until focus leaves it, then stops being a tab stop. With stacked cards, focus on the region moves to the cards' list when the window crosses below 768px, and back to the region when it crosses back.
- **Stacked cards** below 768px have no region and no fade; they do not scroll sideways.

## Fit at 1280: pins, least width, priority, money and the sticky header (#5707 UX review)

From the UX/UI review of 7 Nov 2026 (P1-1 and P2-9). At 1280, the most common laptop width, the frame is 908px wide, and tables wider than that cut off their row actions. Each column states how it behaves; the kit does the rest. Stacked cards below 768px ignore all of this.

- **Pin the name and the action** with `pin: "start"` on the column that names the row (the member, the conversion ID, the program) and `pin: "end"` on its action column. While the table scrolls sideways, those two cells stay on their edge of the frame, header and every row, so the name and the action are always on screen together. One column per side; two on one side throw. A pinned cell sits on its row's own ground (`subtle` in the header, `surface`, or `accent-tint` on the selected row), reaches over the row's 16px side or the 12px gap so nothing peeks past it, and draws a divider shadow (`shadow-pin-start`, `shadow-pin-end`, light and dark tokens) only while columns scroll under it. A pinned side draws no edge fade; the shadow marks it. The frame's scroll padding is the pinned widths, so a control reached by Tab scrolls clear of them instead of under them.
- **Least width from the columns.** Give each column a px least size in its track: `"96px"`, or `"minmax(120px, 1fr)"` for a column that can wrap. When every column has one and the page passes no `minWidth`, the table's least width is the row's 32px of sides, the 12px gaps and those least sizes, so it wraps to fit its frame before it scrolls. A track that may shrink to nothing (`minmax(0, 1fr)`) keeps the old 1000px. A page's own `minWidth` still wins. An ID with its copy button never wraps, so its column's least size is the ID's width (204px for a member).
- **Low-priority columns** with `priority: "low"` hide below 1440px, header, cells and track, and count again from 1440px. Use it for a column that adds little at 1280, such as Market when it mostly shows a dash. Never on a pinned column. A card below 768px still holds it under More details.
- **Money** with `type: "money"` on every amount column: the header and the cell sit at the right in tabular digits, the amount's caption and note too. A guard test (`moneyColumns.guard.test.ts`) fails on an amount header that is not money; a rate, a share or an editor's input box is exempt.
- **Sticky header.** The header row sticks to the top of the scroll region. A frame that scrolls sideways always scrolls up and down as well, so the region is never taller than the window under the top bar (and above the phone dock, the frame's room under the page and the pager, see below), and a long list scrolls under its header inside it. Rows taller than the region make it a tab stop too, named "<title>, scrolls up and down" when it does not also scroll sideways.
- **Word breaking.** Text cells (`TextCell`, `MemberCell`) break between words, and inside a word only when that word alone is wider than its column. Never `[overflow-wrap:anywhere]`, which broke "Shopee" and "Thailand" mid-word; give the column a least size that fits its usual words instead. Every cell caps each child at its width (`[&>*]:max-w-full`), because a flex child is as wide as its longest word and `break-words` does not count that break: without the cap an email or an account number runs into the next column. A line of your own inside a block of your own needs `max-w-full` too (MemberCell's name, Withdraw's Pay to).

### Pins, the header and the region (review round 1)

- **A pinned cell is as tall as its row**, so a taller cell scrolling under it never shows below it. In a compact row its content stays centred.
- **A menu inside a pinned cell.** A sticky cell is its own stacking layer, so a popup inside it would paint under the next rows' pinned cells and lose their clicks. While a control in a pinned cell is expanded (`aria-expanded="true"`, as every menu opener sets), the cell rises above the other pins but stays under the sticky header and the fades: rows scrolling up carry it, menu and all, under the header, which keeps its own clicks (review round 2). The layers, low to high: pins 1, the open pin 2, the header 3, the fades 4, the side panel 10. Give every popup opener `aria-expanded`.
- **Keyboard focus clears the header too.** The region's top scroll padding is the header's height, so Shift+Tab back up the rows never leaves a control under the sticky header.
- **A new list opens at its top.** When the page changes, or a filter or sort brings a new first row, the region scrolls back to its top. A re-read of the same rows, or a row leaving further down, keeps the place.
- **The focused row's ring** shows on the outer edge of a pinned cell that covers the row's side.
- **Inside a kit scroll box** (`DetailPanel` and `Dialog`, both marked `data-scroll-host`) the region has no window-height bound: the box already scrolls, so a table there (a panel's, the referral receipt's) never becomes a second scroll box. A new kit box that scrolls and can hold a table carries the same mark.

### The pager and the page's end (review round 2)

- **The bound leaves room for what is under the region.** Its height is the window under the top bar, less the phone dock, the frame's room under the page (`--admin-content-foot`: the content area's bottom padding plus the frame card's 8px margin and 1px border, published by the frame), the pager (`--ggc-table-foot`: measured from the region's bottom to the pager's, so the pager inside the card, or the 10px gap and the pager below it, on one line or two) and 16px. So with the page scrolled to its end, Next and the sticky header are on screen together: at 1280x800 the header sits 15px (Withdraw) and 17px (Conversion lists) under the top bar. The table-fit harness checks it (check 14).
- **Classic scrollbars.** The 1280 fits leave 2 to 10px of room (Withdraw is 900px in a 908px frame). A classic vertical scrollbar, the default in Chrome and Edge on Windows, takes about 15px of the region once its rows scroll, so these tables scroll sideways by a few pixels there. The pins still hold the name and the action, so nothing is cut off. The harness runs on overlay scrollbars and cannot see it.

## Stacked cards below 768px (#5707)

Preview: `preview-stacked.html`, the Claims list at 390px.

- **Opt in per page** with `stacked`; each list page adopts it in its own PR (#5707 S12). A table that leaves it out keeps its minimum width and scrolls sideways at every width, so a dense report table stays a table.
- **One mode at a time.** Below 768px (Tailwind's `md`, where the frame's dock gives way to the rail) the rows are drawn as cards and the table is not in the page. From 768px the table is back, unchanged. The server and the first paint draw the table, and a phone swaps to cards as soon as the page loads.
- **What you provide:**
  - `title(row)`: words that tell this record from every other row on the page, which become the card's heading. On a queue a brand repeats, so pair it with the record's own ID or date: "Shopee TH order 1234567890120001", or the member with the day filed. The title also names the card's action group and its More details, so two cards with one title cannot be told apart by heading or landmark navigation. It is text, never a control.
  - `status`: the key of the column whose cell is the status pill.
  - `facts`: two to four column keys, in the order the card shows them.
  - `action`: the key of the column that holds the row's primary action.
  - `headingLevel`: 3 by default, under the list's `h2` title; 4 when the list title is an `h3`; 2 on a page whose list sits straight under its `h1` with no `h2` (Admin users, Roles). Test the parts with `stackedCard()` from `redesign/testing/stackedCards.ts`: it checks the heading nests one level under the heading before the list, and reads the status, facts and action where the card draws them, never under More details.
- **Same data, same actions.** Every part names a column, so the card draws that column's own cell, never a second copy. Every column the card does not name goes under a closed "More details", in table order. A phone keeps every value and every control the row has. A cell that draws nothing (`null`, `false` or an empty string) takes no space on the card: no fact row, no More details line, and no action group. A page that renders the action as `mayWrite ? <Button /> : null` therefore gives a Viewer no empty "Actions for <record>" group. Put that check in the cell function itself. A component that returns `null` (`cell: (row) => <ActionFor row={row} />`) still leaves its wrapper, which the card hides while it is empty (the action group, the status and a fact row), but a More details whose every column draws nothing that way still shows its summary. A key that names no column, a column named twice, or fewer than two or more than four facts throws at every width, so the page's own tests catch it.
- **Anatomy:**
  - List: a `ul` (`role="list"`) named by `title`, cards 10px (`space-10`) apart.
  - Card: `surface` fill, 1px `line` border, `radius-xl`, 16px padding, 12px between its parts. The selected record (`selectedKey`) is `accent-tint` with `aria-current="true"`; a row just given is `accent-tint` alone, as in the table.
  - Head: the heading in `body-strong` (an `h3` by default), with the status pill and its caption at the right end.
  - Facts: a definition list, 8px apart. The column header in `caption` `ink-faint` (weight 500) sits in an 88px label, and the column's cell takes the rest of the line, at least 200px. When the card is too narrow for both (a 360px phone), the cell drops under its label. A 24-character ID with its copy button then still fits, since an ID in a table cell never wraps.
  - More details: a `summary` in `label` `accent` with a 16px chevron, 44px tall. Screen readers hear "More details for <record>". It opens to the remaining columns in the same label and value rows.
  - Action: the action column's cell in a group named "Actions for <record>", drawn only when the cell has something in it. Every button, link or select in it is at least 44px tall, and every button or link 44px wide, so an icon-only button such as More is a 44px target too. Only a button or a link that is a direct child of the group grows to share the line; anything else, such as a status pill (Roles' "Built in") or a wrapper around a menu button, keeps its own size. A menu opened from a wrapped button (Admin users' "More for") is therefore anchored to the button's left edge below 768px (`max-md:left-0 max-md:right-auto`), so it opens across the card, not off the screen.
  - Pager: the same pager with the same range and moves, its controls 44px tall. The board's inside pager (Withdraw) sits in a frame of its own under the cards.
- **Keyboard and screen readers.** Each card is a list item with a heading, so list and heading navigation reach every record. Tab follows the card: status, facts, More details, then the action. When the window crosses 768px with focus inside (a phone turned on its side, browser zoom, Split View), focus moves to the same control in the other mode, opening More details when the control is there. In a cell with two or more controls it is the same one: Reject stays Reject. A pager control keeps focus: the pager below is the same element in both modes, and the board's inside pager hands focus to the same step, or to the step still enabled. The card heading, More details and a part of a cell that is not a control have no twin, so focus goes to the record's heading on a card, or to its row in the table, never to a control the user did not pick. Focus never drops to the page.
- **Phone dock.** The frame keeps the dock's space free at its foot, and a control on a card or in the pager under the cards that takes focus scrolls clear of the dock (`scroll-margin-bottom` from `--admin-dock-height`, set once on the cards' root).
- **Dark mode and motion.** The cards use the same tokens as the table, so dark mode follows them. Nothing moves: no transition, no animation, so reduced motion needs no change.
- **Choosing facts.** Pick the two to four values an admin needs to choose the record, such as when it was filed, who it belongs to and the amount. Everything else stays one tap away under More details.

## Do / Don't

- Do put the date over the time in the first column, and the member cell (MemberCell) in the second.
- Do give every status a pill that states its state in words, using the pairs in status-language.md.
- Do write headers in sentence case: "Brand and order", "Sale amount".
- Don't squeeze a column below its least size or drop a column to fit. Give it a least size, pin the name and the action, mark a low-value column `priority: "low"`, and let the frame scroll sideways; on a list or queue page, opt in to stacked cards below 768px.
- Don't wrap a DataTable in a scroller of your own, or add your own tab stop, label or fade to its frame. The kit's frame is the scroll region.
- Don't leave a column off a stacked card to hide it. A column the card does not name stays under More details.
- Don't add a notice that repeats the status, date or amount a row already shows.
- Don't join a date and time with " · " in a table cell. Pass the time as `sub`, so it sits on its own line.

## Source

- `parts/blocks.html`: the `isTable` block, with its `hasPager` pager, `hasId` cells and `hasFoot` notes.
- `parts/M.html`: the Claims table on Page 5 (`table()`, `pager()`, `row()`, `brandCell()`, `statusCell()`, `actionCell()`), with the Filed, Member, Brand and order, Sale amount, Status and action columns.
- `parts/R.html`: the `when()` helper and the Given rewards rows, tinted when `r[10]` is true.
- `parts/common.js`: the cell helpers `T()`, `P()`, `Bt()` and `memberCell()`.
