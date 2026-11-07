# DetailPanel

The side panel that slides in over a list at 440px to show one record: a header with its title, status and Filed line, and a scrolling body of sections.

## When to use

- When a row action opens one record. Use Review for a record waiting on the admin and View for the rest. The list stays visible behind the panel, and the opened row stays highlighted in `accent-tint`.
- Not for a form that needs the full width. The give form on Rewards and compensation stays on the page.

## What you provide

- `title`: "Brand · amount", for example "Shopee TH · 1,290.00 THB" (`panel.title`).
- `status`: the pill text and its colours (`panel.pill`, `panel.pillBg`, `panel.pillFg`). Use only the pairs in `status-language.md`.
- `filed`: the Filed line, "Filed dd/mm/yyyy · hh:mm" (`panel.sub`).
- `close`: the close handler (`panel.close`).
- `sections`: the body blocks, in order (`panelBlocks`): Progress; Missing conversion details; the action (tick to confirm, only when the admin can act); Partner's answer (only once the partner has answered); Member (name, user ID, email and phone); Partner tracking; Admin notes.

## Anatomy and sizes

- Panel: absolute, pinned to the top, right and bottom of the main panel. Width 440px (`panel-width`) from 768px on every page and in both densities (28 Oct 2026), `max-width: 100%`. Below 768px it is a full-screen sheet (see "Below 768px"). `surface` fill, 1px `line` left border, `shadow-panel`. A column.
- Densities: `compact` is the spacing below (the Missing conversions board). `roomy` is the Withdraw board's: 20px above the title and 16px below it, a 20px body with 20px between sections, and a boxed close button. Only the spacing differs; the width is the same.
- Header: padding 16px 20px, 12px gap, 1px `line` bottom border.
  - Title row: wrapping, centred, 8px gap. Title is `section-title` (20/28, 700), margin 0.
  - Status pill: `caption-strong` (12/16, 500), `radius-pill`, padding 2px 8px, with the pair's fill and text.
  - Filed line: `caption` in `ink-faint`, 2px below the title row.
  - Close button: 36 × 36, `radius-md`, transparent, 18px icon with a stroke width of 2, `ink-muted`. Its label is "Close claim", in both aria-label and title.
- Body: padding 16px 20px 24px, 16px gap between sections, `overflow-y: auto`.
- Section: 10px gap. Title row is at least 32px tall. The title is `card-title` (16/24, 700).
- Block: `surface` fill, 1px `line` border, `radius-xl`, padding 4px 16px. Parts inside are padded 12px 0. Every part after the first has a 1px `line` top border.
- Row: at least 32px tall, with a 128px label column in `ink-muted` (`body`) and a value column in `ink` (`body`). IDs use `id-body` (14/20, mono). A 28px copy button (`radius-sm`, `ink-muted`) sits in its own column. The source's `lines()` default is 140px; this panel passes 128px.
- Details block rows: Partner (no copy button), Order ID and Sale amount (each with a 28px copy button).
- Member block rows, in this order: Name (no copy button), User ID (`id-body`, mono, with the copy button), Email (`body`, with the copy button) and Phone (`body`, never mono, with the copy button).

## States

- Closed: the panel is not rendered and the list uses the full width.
- Open: the panel slides in from the right with `shadow-panel`. The opened row is highlighted in `accent-tint`. The opening is one of the two motions in the system (the dialog is the other). Reduced motion turns it off.
- The action block appears only when the admin can act on the claim.
- Partner's answer appears only after the partner has answered.
- A claim already sent shows the green "Submitted by" banner (Notice). A claim with no tracking shows the amber notice (Notice).

## Below 768px (#5707 S10)

- The panel opens as a full-screen sheet: DetailPanelDock fixes its box to the whole window, under the mock banner's inset and over the top bar and the phone dock (z 45; a Dialog, at 50, still opens over it). The panel takes the window's width, and its footer stays pinned under the scrolling body, clear of the home bar.
- Back, a 44px text button with the left arrow, sits top left above the header, in place of the close icon. Back and Escape close the sheet.
- The sheet is modal (`aria-modal`): everything around it in the page, the list, the top bar and the dock, is `inert`, so focus stays in the sheet and a screen reader reads only the sheet. Parts drawn at the body (a Dialog, a Toast) stay live.
- On close, focus returns to the row that opened it. A tap in Safari never focuses the row it presses, so the panel takes the control pressed in the same task as its opener.
- Crossing 768px while open swaps the two looks in place: the sheet takes hold (focus moves in) or lets go (the list is live again).
- From 768px nothing changes: the 440px side panel, the close icon, not modal, and the list stays live.

## Do / Don't

- Do keep the section order: Progress, details, the action, Partner's answer, Member, Partner tracking, Admin notes.
- Do show the status in words beside the title, with the Filed line under it.
- Do follow the copy rule for each block. Details block: copy buttons on IDs and amounts only. Member block: User ID, Email and Phone each get the 28px copy button.
- Don't repeat in a notice what the progress or details already say.
- Don't set a phone number in mono, and don't add a scrim over the list. `shadow-panel` is the only resting shadow besides dialogs.

## Source

- `parts/M.html`: the `<aside>` (panel frame, header and scrolling body) and the `panel` object built from the claim (title, pill, pillBg, pillFg, sub, close).
- `parts/M.html`: `panelBlocks` (the Progress steps, the details block, the banners, the Member block with `ln('Email', …, { copy: true })` and `ln('Phone', …, { copy: true })`, the Admin notes form and timeline).
- `parts/blocks.html`: the section head (`h3` with `min-height: 32px`).
- `parts/helpers_d.js`: `ln()` and `lines()` for the detail rows and blocks.
