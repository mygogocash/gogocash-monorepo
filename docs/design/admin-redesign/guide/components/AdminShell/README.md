# AdminShell

The frame every admin page sits in: a 64px icon rail, the section nav, and the breadcrumb bar with global search and the account button.

## When to use

- On every admin page. The page chooses which section, nav item and crumbs are current; the frame itself does not change.
- A page outside the menu (`/403`, `/profile`, `/account-settings`; pages 82 and 83) gets the rail only: no section pressed, no section menu, no breadcrumb, until the admin picks a section (#4354).
- Not inside the side panel or the photo viewer. Each has its own header.

## What you provide

- `sectionLabel`: the current section's name, shown as the nav title, for example "Brands and catalog".
- `railTop` and `railBottom`: the rail buttons. Each has `label` (used as the aria-label and title), `d` (the icon path), `pressed` and `pick`. The first five sections go on top; the rest sit below the divider.
- `groups`: the current section's groups. Each has a `title` and `items`. Each item has `label`, `d` (the icon path), `current` (`page` for the current item) and `pick`.
- `crumbs`: the breadcrumb list, each with `label`, `isLink` and `isLast`. The last crumb is the page. It is plain text, never a link.
- `navFlex` (`1 1 304px`) and `showList` (`true`): the nav width and whether the section list is shown.
- The account initials ("AD" for admin.ad). The source hardcodes them; the page passes them in.

## Anatomy and sizes

- Frame: one row on `page`. The nav is `1 1 304px`. The main panel fills the rest, with an 8px margin, `surface` fill, 1px `line` border and `radius-2xl`.
- Rail: 64px wide (`rail-width`), padding 16px 0, centred column with a 6px gap, 1px `line` border on the right.
- GO tile: 36 × 36, `radius-lg`, `accent` fill, `on-accent` text "GO" (12/16, 700). It has 14px space below it.
- Rail button: 44 × 44, `radius-lg`, 20px icon with a 1.75 stroke. Divider: 24 × 1 `line` with an 8px margin above and below. With the rail's 6px gap, the divider sits 14px from the buttons on each side.
- Nav column: padding 20px 12px 24px 14px, 20px gap between the title and the groups.
- Section title: `card-title` (16/24, 700), padding 0 8px.
- Group title: `caption` in `ink-muted`, padding 0 8px 6px.
- Nav item: padding 7px 8px, `radius-md`, 10px gap, 18px icon. Text is `body` (14/20, 400). The current item is `body-strong` (700).
- Breadcrumb bar: padding 12px 24px, 1px `line` bottom border, 12px gap. It wraps.
- Crumbs: `ink-faint` in `body`, with a 14px chevron. The current crumb is `ink` at weight 500 (`label`).
- Search: 36px high, `radius-md`, 1px `line` border, `field` fill. Width `0 1 300px` with a 180px minimum. Icon 16px in `ink-faint`. The ⌘K hint is `caption` in `ink-muted` on `subtle`, with a 1px `line` border, `radius-sm` and padding 2px 6px.
- Search placeholder clip: at 300px the input is about 213px wide, and "Search members, orders, partners" needs about 221px, so its end is cut off ("…parti"). The source clips it the same way. Owner decision: shorten the placeholder (for example "Search members, orders") or let the box grow to about 330px.
- Account button: 36 × 36, `radius-pill`, `ink` fill, `surface` text (12/16, 700). It follows the search in the same row, 12px after it.
- Wrapping: below about 960px the bar wraps. The breadcrumb takes the first row, and the search and the account button take the second.

## States

- Rail button: default (transparent, `ink-muted` icon) or selected (`accent-soft` fill, `accent` icon, `aria-pressed="true"`).
- Rail only: every rail button has `aria-pressed="false"`, and the pane is the rail's 64px.
- Nav item: default (`ink` text, `ink-muted` icon) or current (`aria-current="page"`, `accent-soft` fill, `accent-strong` text, `accent` icon, weight 700).
- Breadcrumb: earlier crumbs are buttons. The last crumb is plain text with `aria-current="page"`.
- Search: idle with its placeholder. Focus shows the 2px `focus` ring with a 2px offset.

## Do / Don't

- Do mark the current section in the rail and the current item in the nav, and end the breadcrumb with the page name.
- Do use sentence case for nav labels and crumbs: "Brands and catalog", "Missing conversions".
- Do keep the search placeholder and the ⌘K hint. Enter opens Find linked records (`/ops-search?q=`) with the query; the box is hidden for a role that cannot open that page (#4354).
- The account button opens the profile menu (see FrameProfileMenu).
- Don't add emoji, a second logo or a redrawn partner or bank mark. The only mark is the GO tile.
- Don't put a page header or a filter row inside the breadcrumb bar. The page header comes directly below it.

## Source

- `parts/shell.html`: the rail, the divider and the section nav (`<nav aria-label="Admin sections">`).
- `parts/header.html`: the breadcrumb bar, the search label with the ⌘K hint, and the account button. Its search input has `outline: none`, which hides the focus ring. This card does not copy that rule. Owner to remove it in the source.
- `parts/common.js`: the `I` icon paths, `SECTIONS` (key, label, `d`, groups of `[label, icon]` items), `railItem()` and `shellVals`. The rail splits the sections at five.
- `parts/M.html` (the Missing conversions page): `navFlex: '1 1 304px'`, `showList: true`, and the two crumbs.
