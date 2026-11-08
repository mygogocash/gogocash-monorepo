# CommandPalette

The admin frame's command palette (#5796): Cmd+K, Ctrl+K or the top search box (below 640px, the bar's search icon) opens it over any redesigned page, and the admin jumps to any page their role can open without leaving the page they are on. Typed text that no page name matches (an ID, an email, a phone number or an order number) still opens Find linked records, as the top search box did (#4354).

Slice 1 is the shell and the page jumps; it reads nothing from the server. Member and record lookup (slice 2) and recent records (slice 3) come later on the same card.

## When to use

- Only in the redesigned frame (`AdminFrame`), which mounts it once. Pages never draw their own. With the `frame` piece off, the classic frame is served and no palette opens.

## What it lists

- The pages the menu offers this admin, by the menu's own rule (`visibleFrameSections`), in menu order. A page the menu hides from a role is never offered.
- Each option is the page's name, described by its place in the menu ("Money › Money out"); an untitled group, or one named like its section, adds nothing, as in the breadcrumb.
- Typing narrows the list to the pages that hold every typed word, in any case and any order, in their name or their place. A name that starts with what was typed comes first, then a name that holds every word, then a page found by its section or group.
- With text typed, and for a role that can open Find linked records, the last option is "Find linked records for “…”", described as "A whole ID, email, phone number or order number". Page names hold no digits or "@", so an ID matches no page and is the only option: Enter opens Find linked records with it (spaces at either end dropped).

## Anatomy and sizes

- The kit Dialog's `palette` placement at 640px: below 640px the whole window, from 640px a centred box 12% down the window, at most 560px tall.
- Title: "Find a page or record", or "Find a page" for a role that cannot open Find linked records. Close icon "Close" (44px below 640px).
- Combobox: 36px, the top search's look (hairline border, `field` fill, the 16px search icon). Placeholder "Type a page name or an ID" (or "Type a page name").
- Options: 44px rows, the 18px page icon, the name in `body` 500 and the place in `caption` `ink-muted` under it. The active option takes the menu's current-page look: `accent-soft` fill, `accent-strong` text, `accent` icon. Only the list scrolls; the active option is kept in view.
- Nothing matches (a role with no record search): StateBlock's empty state, "No page matches “…”" and "Check the spelling, or find the page in the menu."

## Keyboard and screen readers

- The combobox keeps focus (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`, `aria-controls` on the "Pages" listbox) and names the active option with `aria-activedescendant`; the active option is `aria-selected="true"`.
- Down and Up move the active option and wrap at either end; Home and End go to the first and the last; Enter opens it. Typing makes the first option active again. Enter that confirms a word being composed (Vietnamese, Japanese input) opens nothing.
- A polite status line says how many pages match ("3 pages match", "No page matches").
- Tab stays inside (the combobox and Close). Escape, Close or a press beside it close it with focus back on the opener (the top search box, the phone bar's search icon, or the control that had focus when Cmd+K was pressed; the page when nothing had focus).
- Opening a page or Find linked records closes it and puts focus on the page (`main`, focusable for that one move), since the page changes under it. A press on an option never takes focus off the combobox first.
- Cmd+K and Ctrl+K: Shift or Alt with them does nothing. The key that types "k" opens it on any layout; on a layout that types no Latin letter there (Thai), the physical K key does. While the palette is open the shortcut keeps it open; while another dialog or a section sheet is open it opens nothing over it. The frame keeps the shortcut from the browser on every redesigned page.
- The palette belongs to the page it was opened on: a path change (Back, Forward) closes it.

## Source

- Card #5796 (founder decision, 7 Nov 2026; UX/UI review finding P1-4). Code: `apps/admin/src/redesign/frame/CommandPalette.tsx`, `commandPaletteModel.ts`, and the shortcut in `AdminFrame.tsx`.
