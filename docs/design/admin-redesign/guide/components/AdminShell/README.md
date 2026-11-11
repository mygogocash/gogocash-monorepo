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
- Search placeholder: the board's "Search members, orders, partners" promised a name search the box itself does not do (its server read matches a whole ID, email, phone number or order number; the palette it opens finds members by name, email or phone from three characters, #5796 slice 2b), and at 300px it was cut to "…parti". The box now says "Find by ID, email, phone or order no." and its name says "Find by ID, email, phone or order number", in full, since a screen reader reads "no." as the word "no" (#5707, UX review P1-4).
- Account button: 36 × 36, `radius-pill`, `ink` fill, `surface` text (12/16, 700). It follows the search in the same row, 12px after it.
- Wrapping: below about 960px the bar wraps. The breadcrumb takes the first row, and the search and the account button take the second.

## States

- Rail button: default (transparent, `ink-muted` icon) or selected (`accent-soft` fill, `accent` icon, `aria-pressed="true"`).
- Rail only: every rail button has `aria-pressed="false"`, and the pane is the rail's 64px.
- Nav item: default (`ink` text, `ink-muted` icon) or current (`aria-current="page"`, `accent-soft` fill, `accent-strong` text, `accent` icon, weight 700).
- Breadcrumb: earlier crumbs are buttons. The last crumb is plain text with `aria-current="page"`.
- Search: idle with its placeholder. Focus shows the 2px `focus` ring with a 2px offset.

## Phones and tablets (#5707)

- From 1024px: the rail and the section menu, as above.
- 768 to 1023px: the rail alone, sticky at the window's height (it scrolls when the window is shorter than the rail). A rail button opens that section's pages in a side sheet. The open page's section is marked `aria-current="page"`; there is no `aria-pressed` and no collapse button.
- Below 768px: a bottom dock, fixed while the page scrolls, with the home bar's safe area under it (`env(safe-area-inset-bottom)`). It holds four sections plus More, each a 48px target (64px as drawn) with its icon and label always shown. The four are the classic phone dock's daily four, Home, Money, Members and Brands, in rail order; a section the admin cannot open gives its slot to the next one in rail order, and with five sections or fewer all of them sit on the dock and there is no More.
- Dock button: the section's icon in a 56 × 32 pill, its label in `caption` under it. The open page's section (or More, when the page is under More) fills the pill with `accent-soft`, draws the icon in `accent-strong` and the label in `ink` bold, and carries `aria-current="page"`. Each button says it opens a dialog (`aria-haspopup="dialog"`, `aria-expanded`).
- A dock button opens its section's pages in a bottom sheet (the kit Dialog's `sheet` placement); More opens every other section, each under its own heading. Page links are 44px targets. Focus moves to the first page, Tab stays in the sheet, and Escape, Close or a press that starts and ends beside it return focus to the button that opened it. Following a link closes it and puts focus on the page (`main`, focusable for that one move), not on the button: the page changes under it. A link opened in a new tab or window (Cmd, Ctrl, Shift, Alt or the middle button) leaves the sheet open and focus where it is, since this tab does not move. The sheet scrolls its list only, so its title and Close stay in view. A sheet belongs to the page it was opened on: a path change (Back, Forward, a swipe) closes it for good, so coming back to that page never opens it again; a change to the query alone leaves it open.
- The dock hides while the on-screen keyboard is open: a field that takes typing has focus and the visible viewport has shrunk by more than 150px. Its space stays, so the page never changes height under the caret.
- The frame publishes the dock's height plus the safe area as `--admin-dock-height` below 768px, on the frame and on the window's root (`<html>`), so a toast drawn at the body reads it too. The frame's foot, every sticky bottom bar (UnsavedBar, Create brand's bar, Sign-in options), every toast or line fixed to the window's bottom (Create brand's toast, the Brands toast, Markets' waiting line) and the side panel's height leave that space free. `frame/dockClearance.guard.test.ts` fails on a `sticky` or `fixed` bottom offset under `src/redesign` that leaves it out; the dock itself is the one exception.
- Below 640px the breadcrumb bar is one row, 69px tall: the open page's crumb alone (no arrow), a 44px search icon and the 44px account button. The search box is not drawn there, so the ⌘K hint never shows on a phone, which has no ⌘ key. The icon opens the command palette, which fills the window below 640px (#5796); Escape, Close or a press beside it put focus back on the search icon, and a new page closes it. The account menu is the kit Dialog's bottom sheet, with 44px rows and Sign out. From 640px the bar is as drawn above (#5707, UX review P1-5).
- There is no menu button or menu drawer at any width.

## Do / Don't

- Do mark the current section in the rail and the current item in the nav, and end the breadcrumb with the page name.
- Do use sentence case for nav labels and crumbs: "Brands and catalog", "Missing conversions".
- Do keep the search placeholder and, from 640px, the ⌘K hint. The box is the command palette's door (#5796, see CommandPalette): a click, Enter, the down arrow or the first typed character opens the palette with what was typed, and the box stays empty. Below 640px the bar's search icon is the door instead. In the palette, an ID, email, phone number, order number or name also lists the members and records it finds, after the pages, and Find linked records (`/ops-search?q=` for an exact ID) stays the last option, as the box offered it (#4354, #5796 slice 2b). While an input method (Japanese, Vietnamese) is building a word, the box waits and opens the palette with the whole word. The box and the icon are hidden for a role that cannot open that page; Cmd+K and Ctrl+K still open the palette for its pages, at every width.
- The account button opens the profile menu (see FrameProfileMenu).
- Don't add emoji, a second logo or a redrawn partner or bank mark. The only mark is the GO tile.
- Don't put a page header or a filter row inside the breadcrumb bar. The page header comes directly below it.

## Source

- `parts/shell.html`: the rail, the divider and the section nav (`<nav aria-label="Admin sections">`).
- `parts/header.html`: the breadcrumb bar, the search label with the ⌘K hint, and the account button. Its search input has `outline: none`, which hides the focus ring. This card does not copy that rule. Owner to remove it in the source.
- `parts/common.js`: the `I` icon paths, `SECTIONS` (key, label, `d`, groups of `[label, icon]` items), `railItem()` and `shellVals`. The rail splits the sections at five.
- `parts/M.html` (the Missing conversions page): `navFlex: '1 1 304px'`, `showList: true`, and the two crumbs.
