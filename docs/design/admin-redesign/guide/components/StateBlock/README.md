# StateBlock

One look for every state a page draws: loading, empty, could not load, not available yet, waiting on the server, and switched off.

## When to use

- Loading: while a list, the summary frames or a panel section load. The frames and filters around it stay in place.
- Empty: a list with nothing to show. Filtered, it offers "Clear filters". Not filtered, it offers the next step.
- Could not load: a read that failed. It shows the API's reason as it came, and "Try again".
- Not available yet: a number the server does not have yet. Never draw 0 for it.
- Waiting on the server: a drawn part whose server is not live yet (guideline section 6). The part shows greyed with that line.
- Switched off: a feature behind a switch that is off. One grey line names the switch.

Not for:

- A field error. The field shows its own red helper line (FormField).
- A refused save. Show the server's words in the section's error line or the dialog.
- A refused read (a 403). Could not load always offers Try again, which cannot change a refusal: use RefusalLine.

## What you provide

- `variant="loading"`: `shape` (`rows` for a table or list, `frames` for summary frames, `lines` for a text block), `count` (default 5 rows, 4 frames, 3 lines), `label` for screen readers ("Loading brands"; default "Loading"). While loading, the page keeps Export off, and the page puts `aria-busy={loading}` on its own list container.
- `variant="empty"`: `title` (one sentence, "No brands match these filters in Thailand"), optional `text` (one more sentence), `onClearFilters` when the list is filtered, `action` (a Button or ButtonLink) for the next step when it is not.
- `variant="error"`: `what` ("brands" reads "Could not load brands"), `reason` (`getApiErrorMessage(error)`, unchanged), `onRetry`.
- `variant="notYet"`: `label` ("Clicks today").
- `variant="waiting"`: the drawn part as `children`.
- `variant="off"`: `switchName`, the name admins know ("Extra cashback"), which reads "Switched off: Extra cashback".

## Anatomy and sizes

- Empty and Could not load: the approved dashed box. 1px dashed `line-strong` border, `radius-xl`, padding 40px 24px, centred, gap 8px. A 28px icon in `ink-faint` (search when filtered, inbox when not, warning when it could not load), the sentence in `body` bold `ink`, the second sentence in `body` `ink-muted` (max 420px), then one row of 36px secondary buttons 8px below.
- Loading, rows: a `line` bordered block with `radius-xl`, a 36px `subtle` head, then rows of 14px 16px padding over a `line` hairline, each with a 40px `subtle` tile and two pill bars (`line`, then `subtle`).
- Loading, frames: boxes at least 180px wide with 12px gaps, each with two pill bars. Loading, lines: 12px pill bars 8px apart.
- Nothing moves: the blocks do not pulse (guide: motion only for the side panel and the dialog).
- Not available yet: 1px dashed `line-strong`, `radius-xl`, padding 14px 16px; the label in `caption` `ink-muted`, then "Not available yet" in `body` `ink-muted` 500.
- Waiting on the server: the part at 50% opacity, unusable, then "Waiting on the server" in `caption` `ink-muted` 8px below.
- Switched off: one line in `body` `ink-muted`.

## States

- Loading: a `status` region read as its label. Pages put `aria-busy={loading}` on the list's own container (the table or list being loaded), not on this region.
- Could not load: announced as an alert.
- The other variants are static.

## Do / Don't

- Do keep the frames and filters on the page around an empty or failed list.
- Do show the API's reason word for word.
- Don't draw 0, "-" or a blank for a number the server does not have yet.
- Don't animate the loading blocks.
- Don't write "No data". Say what is missing and in which country.

## Source

- `apps/admin/src/redesign/ui/StateBlock.tsx` and its test.
- `docs/design/admin-redesign/canvas/project/BrandsStates.dc.html`: the empty box (line 181), the loading rows (line 897).
- `apps/admin/src/redesign/brands/StateBox.tsx`: the Brands-only box this generalises; Brands keeps it until its page ticket moves.
