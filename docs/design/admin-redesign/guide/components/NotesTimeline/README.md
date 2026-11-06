# NotesTimeline

Admin-only notes on one record: a heading with the note count, a box to add a note under it, and the history as a timeline, newest first.

## When to use

- The last section of a record's side panel, after Progress, Details, The action, Partner's answer, Member and Tracking.
- To keep the team's working notes on one record, where the next admin can read them in order.

Not for:

- Anything the member should see. Only admins see notes, and the member never does.
- Several records at once. Each timeline belongs to one record.

## What you provide

Heading and count
- `title`: "Admin notes".
- `chip`: the count of notes, not the system line. Example: "2 notes" or "0 notes".
- `desc`: "Only admins see notes. The member never does."

Add a note (the form box)
- `fields`: one field, labelled "Add a note". `value` is the draft and `change` updates it. `placeholder` is a hint, for example "e.g. Filed in the partner tool, ticket IA-552019".
- `formBtn`: "Add note".
- `formPick`: adds the draft as the newest note, then clears the field.
- `formDisabled`: true while the draft is empty.

History (the timeline)
- `items`, newest first. Each item has:
  - `when`: the time, as `dd/mm/yyyy · hh:mm`.
  - `title`: the author, such as "ploy.k" or "admin.ad (you)". The system line uses "GoGoCash".
  - `sub`: the note text, or for the system line, "Claim filed by the member."
  - `dot`: accent for a note, line-strong for the system line.
  - `lineBg`: the connector colour. The last item has no connector.

## Anatomy and sizes

Section
- Column, 10px gap between the heading, the caption and the form box.
- Heading row: wraps, 8px gap, 32px minimum height.
- Heading: `card-title` (16/24, 700), `ink`.
- Count chip: 12/16 `caption`, `ink-muted` on `subtle`, 1px `line` border, `radius-pill`, padding 2px 8px.
- Caption line: 14/20 `body`, `ink-muted`, pulled up 6px under the heading.

Form box
- Padding 16px, 1px `line` border, `radius-xl` (12px), 12px gap, wraps.
- Field label: weight 500, column layout, 6px gap, full width, 160px minimum.
- Input: 40px high, 12px side padding, 1px `line-strong` border, `radius-md` (8px), `field` fill, `ink` text.
- Add note: 36px high (`control-height`), 16px side padding, `radius-md` (8px), weight 500, on its own line under the field, aligned to the start.
  - Enabled: `accent` fill and border, `on-accent` text, pointer cursor.
  - Disabled: `ink-disabled` fill and border, `on-accent` text, not-allowed cursor.

Timeline
- Box: 1px `line` border, `radius-xl` (12px), padding 16px 16px 0.
- Each row: grid of 128px for the time, 12px for the dot column, and the rest. 14px column gap.
- Time: 12px on a 20px line, `ink-faint`, no wrap.
- Dot: 10 × 10 px, 5px top margin. Note: `accent`. System line: `line-strong`.
- Connector: 1px wide, `line`, from below the dot to the next row. None under the last item.
- Author: weight 500 at body size (14/20), `ink`.
- Note text: 12/16 `caption`, `ink-faint`.
- Each row has 16px bottom padding.

## States

- Empty draft: Add note is disabled.
- Draft typed: Add note is enabled.
- No notes: the chip reads "0 notes". The system line still shows.
- After adding: the note becomes the top row, the field clears, and the count goes up by one.

## Do / Don't

- Do put the add box directly under the heading, so the admin writes before reading the history.
- Do keep the caption "Only admins see notes. The member never does." under the heading.
- Do show each time as `dd/mm/yyyy · hh:mm` on one line.
- Do keep the newest note on top and the system line at the bottom.
- Don't count the system line in the chip.

## Source

- `parts/blocks.html` `isTimeline` (lines 126 to 141): the timeline markup.
- `parts/blocks_d.html` `isForm`: the heading, caption, field and Add note button.
- `parts/M.html` admin notes (lines 406 to 423): `addNote`, the note list, and the system line.
- `parts/common.js` `timeline()` and `untitled()`.
