# DetailPanel

The side panel that slides in over a list at 440px to show one record: a header with its title, status and Filed line, and a scrolling body of sections.

## When to use

- When a row action opens one record. Use Review for a record waiting on the admin and View for the rest. The list stays visible behind the panel, and the opened row stays highlighted in `accent-tint`.
- Not for a form that needs the full width. The give form on Rewards and compensation stays on the page.

## What you provide

- `title`: "Brand · amount", for example "Shopee TH · 1,290.00 THB" (`panel.title`).
- `status`: the pill text and its colours (`panel.pill`, `panel.pillBg`, `panel.pillFg`). Use only the pairs in `status-language.md`.
- `filed`: the Filed line, "Filed dd/mm/yyyy · hh:mm" (`panel.sub`). In code, `filedAt` prints it on the viewer's own clock, like every list cell. `filedClock="bangkok"` prints it on the Bangkok clock instead, only on a page whose rows are on the Bangkok clock (Platform activity), so the row and its panel show the same time.
- `close`: the close handler (`panel.close`).
- `sections`: the body blocks, in order (`panelBlocks`): Progress; Missing conversion details; the action (tick to confirm, only when the admin can act); Partner's answer (only once the partner has answered); Member (name, user ID, email and phone); Partner tracking; Admin notes.

## Anatomy and sizes

- Panel: absolute, pinned to the top, right and bottom of the main panel. Width 440px (`panel-width`) from 768px on every page and in both densities (28 Oct 2026), `max-width: 100%`. Below 768px, inside the frame, it is a full-screen sheet (see "Below 768px"); outside the frame it stays 440px at every width. `surface` fill, 1px `line` left border, `shadow-panel`. A column.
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
- Open: the panel slides and fades in from its right edge with `shadow-panel`, and slides out again on close (`motion`, #5709 M2; see the Motion card). Below 768px, as the full-screen sheet, it rises instead (see "Below 768px"). Focus moves in and back at once, never after the motion, and the leaving panel takes no focus or press. Each opening is a new panel: one opened again while the last still slides out starts fresh, with nothing typed before the close. The opened row is highlighted in `accent-tint`. Reduced motion: a short fade, no slide. Outside the frame, or before motion has loaded, it keeps the CSS slide in, which reduced motion turns off. The exit plays only while the panel stays mounted: keep `DetailPanel` (and its DetailPanelDock) on the page and close it with `open={false}`. A panel the page takes off the page to close it (`{row ? <Panel … /> : null}`, a panel that returns `null` with no record, or `open` always true) leaves at once, with no exit (review round 2 of PR #5748, whose Follow-ups list the pages that still do so). While it slides out, a closed panel's body is still mounted and its effects and pending requests still run: code in the body that took "unmounted" to mean "closed" reads `useKitPartOpen()` from `MotionRoot.tsx` instead, which turns false at the close, and a read the body owns lets go of its data at the close too (Held conversions' decision, review round 3 of PR #5748). Test such a page inside a loaded `MotionRoot` as well (`MotionReadyProbe` and `waitForMotion` from `redesign/testing/motion.tsx`), as `HeldConversionsPage.decide.test.tsx` does.
- The action block appears only when the admin can act on the claim.
- Partner's answer appears only after the partner has answered.
- A claim already sent shows the green "Submitted by" banner (Notice). A claim with no tracking shows the amber notice (Notice).

## Below 768px (#5707 S10)

- The panel opens as a full-screen sheet: DetailPanelDock fixes its box to the whole window, under the mock banner's inset and over the top bar and the phone dock (z 45; a Dialog, at 50, still opens over it). The panel takes the window's width, and its footer stays pinned under the scrolling body, clear of the home bar.
- Motion (#5709 M2): the sheet rises from the bottom edge on open and drops away through it on close (`sheet-up`, as the kit's sheets move on a phone), on the same tokens as the side panel. Reduced motion: it is simply in place, with no slide or fade. Outside the kit's motion (before it has loaded) the CSS fallback rises too (`starting:translate-y-full`). Which way it moves is read once, as it opens, so crossing 768px while open keeps it. It lets go at the close, never at the end of its motion: the page is live again at once, and the leaving sheet is no longer `aria-modal` or taken for an open sheet, but inert and hidden from assistive tech while it drops away.
- Back, a 44px text button with the left arrow, sits top left above the header, in place of the close icon. It reads "Back to the list" to a screen reader (the visible word first), so it is never confused with a panel step's own "Back", such as Withdraw's confirm step. Back and Escape close the sheet.
- The sheet is modal (`aria-modal`): everything around it in the frame, the list, the top bar, the rail, the Skip link and the dock, is `inert`, so focus stays in the sheet and a screen reader reads only the sheet. Parts drawn at the body (a Dialog, a Toast, Create brand's carried toast, Markets' waiting line) stay live, so each draws over the sheet at z 50: a live part under it would take Tab while hidden (`redesignPortalsGate.test.ts` checks every one).
- An outcome line a page draws in its own column (a claim's answer that lands after its panel closed, a Held decision alert) is inert and hidden under an open sheet until Back, so a screen reader never announces it. Show an answer for another record in the open panel or at the body, not only in the list.
- On close, focus returns to the control that opened it (a row button, a link, a `role="button"` row or a focusable card). A tap in Safari never focuses the control it presses, so the panel takes the control pressed in the same task as its opener.
- Crossing 768px while open swaps the two looks in place: the sheet takes hold (focus moves into the panel, unless it is already in it, such as in a field being typed in) or lets go (the list is live again; focus on Back moves into the panel).
- One panel at a time per page: opening one closes the other, and the closed one keeps what was typed (and the answer it showed) until it opens again; its own close, or a write that went through, drops it. If a page still has two open, in one dock or two, the kit keeps both sheets live, and the list stays inert until the last closes, whichever closes first and however often the window crosses 768px, so they can never lock each other out.
- Only inside the frame. A page drawn outside it (the classic layout with the frame piece off) keeps the sticky 440px side panel at every width, because the classic page column keeps a transform that would trap a window-fixed sheet.
- The system Back gesture (Android Back, an iOS edge swipe) leaves the page rather than closing the sheet, until the open record lives in the address (S13).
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
