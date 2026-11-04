# SideBySideCompare

Two records in two columns, one fact per row, with a "Same on both" pill between the two values of each fact that matches.

## When to use

- Deciding between two records: who owns a MyCashback account (page 14), which account to keep in Merge (page 3), what a partner says against what is saved (Commission's Best rate, page 36).

Not for:

- One record's details. Use KeyValueList.
- More than two records. Show one compare per pair.

## What you provide

- `label`: the table's accessible name ("Compare the two accounts").
- `left` and `right`: each with `title` (the record, for example a MemberCell) and an optional `action` (the "Keep this account" radio, or "Link to this member").
- `rows`: each fact with `label`, `left`, `right` and `same` (true, false, or left out when the fact is not compared). The page or the server decides `same`: a phone written two ways is still one phone.
- `between`: drawn between the two headings (Merge's swap button).

## Anatomy and sizes

- A table in a `line` bordered box with `radius-xl`; below about 640px wide its columns narrow instead of scrolling (a minimum width is a known follow-up).
- Columns: the fact (160px, `ink-muted`, 500), the left record, a 128px middle column for the pill and `between`, the right record.
- The heading row on `subtle`: each record's title with its action 8px under it.
- Rows: 12px 16px padding over a `line` hairline; long values wrap.
- "Same on both": the positive pill (`accent-soft` fill, `accent-strong` text).
- It needs about 640px: a page or a wide dialog, never the 440px side panel.

## States

- Same on both (the pill), not the same (read as "Not the same" by screen readers, nothing on screen), not compared (nothing).

## Keyboard and screen readers

- A real table: each record is a column heading and each fact a row heading, so a screen reader reads every value with its fact and its record.
- Controls in the headings keep their own names; a radio pair shares one `name`.
- When the box is too narrow for the table and holds no control (no `action`, nothing `between`), it is a stop of its own, a region named by `label`, so a keyboard can scroll it in every browser, and the kit Dialog's Tab wrap lands on it (Best rate, #5210). It is read again when the window is resized, and it is no stop while the table fits. With a control in it, Tab reaches the control, which scrolls the box.

## Do / Don't

- Do keep the facts in the same order on every compare.
- Do mark `same` only for facts that show the records belong together (email, phone, sign-in).
- Don't colour different values red: different is not wrong.

## Source

- `apps/admin/src/redesign/ui/SideBySideCompare.tsx` and its test.
- Merge (#4337), step 2: "both accounts side by side, one radio 'Keep this account' on each, a swap button between them. Matching facts carry a 'Same on both' pill." Page 14 (#4197), 1B: the account and each matching member side by side.
