# FilterBar

The search and filter row above a list holds up to three labelled selects, a search box and a More filters button.

## When to use

- Use it above a list an admin narrows by status, partner, brand or a search term.
- Keep to three labelled selects. Put any other filter behind More filters.
- Don't put the time range here. The RangeToggle sits on the list title row, on the right.
- Don't use it for a form. Use FormField for that.

## What you provide

- `searchLabel`: the accessible name of the row and the search box, such as "Search claims".
- `searchPlaceholder`: says what the box matches, such as "Order ID, member, email or brand".
- `filters`: up to three `{ label, value }` pairs, such as Status "Open", Partner "All partners" and Brand "All brands".
- `hasMore`: true to show the More filters button.
- `filtered(block, label, placeholder, selects, more)` in `parts/helpers_d.js` sets all of these on a list block. `label` names the list, such as "claims".

## Anatomy and sizes

- Row: `role="search"` with an `aria-label`. A flex row that wraps, with 10px (`space-10`) between rows and 12px (`space-12`) between items. 2px of padding on top and 4px at the bottom.
- Select labels: `caption` (12/16, 400), `ink-muted`, 4px above the control.
- Select: 36px high (`control-height`, D1 / #4348), min-width 160px (the card's row), 0 10px padding, 1px `line` border, `radius-md` (8px), `field` fill, `ink` text in `body`.
- Search box: a label "Search" in the same style as the select labels. The box is 36px high (`control-height`), with 0 12px padding, 8px (`space-8`) between the icon and the input, 1px `line` border, `radius-md`, and `field` fill. The search icon is 16px in `ink-faint`. The input has no border of its own and fills the rest of the box.
- Search sizing: the box starts at 240px, grows to fill the free width, and never drops below 200px.
- The Withdraw board's tighter row (`height={36}`) keeps the same 36px height with 170px minimum selects and a search box that starts at 280px.
- More filters: 36px high (`control-height`), 0 12px padding, 6px (`space-6`) between a 16px sliders icon and its text. Text is `body` (14/20, 400). `surface-raised` fill, 1px `line` border, `ink` text, `radius-md`.
- Wrapping: items wrap in source order, with More filters last. The row never scrolls sideways.

## States

- Default: each select shows its current value, and the search box shows its placeholder.
- Narrow: the items move onto more rows in the same order. There is no separate narrow layout.
- Focus: the shared 2px focus outline with a 2px offset on each select, the search box and the More filters button.
- The approved drafts show no hover, active or empty look for this row, so this card adds none.

## Do / Don't

- Do name the search box for what it matches: "Order ID, member, email or brand".
- Do keep a visible label above every select. Don't use the placeholder as a label.
- Do keep the row in `role="search"` with a label, so a screen reader can find it.
- Don't add a fourth select. Put the extra filter behind More filters.
- Don't hide the focus ring on the search box. The approved draft does, but the shared focus rule still applies.

## Source

- `parts/blocks.html` filter row (`hasFilters` block, lines 41–63): the row, the selects, the search box and the More filters button.
- `parts/helpers_d.js` `filtered()` (lines 43–46): the helper that sets the filter props on a list block.
- `parts/M.html` claims list, Page 5 (lines 287–296): Status (with the current filter label), Partner "All partners", Brand "All brands", and the search placeholder "Order ID, member, email or brand".
