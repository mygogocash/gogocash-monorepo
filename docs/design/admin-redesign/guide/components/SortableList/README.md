# SortableList

Numbered rows the admin puts in order, by dragging a row or with the keyboard. Each move is announced with the row's new position.

## When to use

- An order members see: top brands, rails, banners, the menu (pages 31, 32, 33, 34, 54, 56, 60).

Not for:

- A table sorted by a column. Use DataTable.
- A list whose order the server decides.

## What you provide

- `label`: the list's name for screen readers, "Top brands in Thailand, in order".
- `items`: `{ id, label }` rows in their current order; `label` names the row in its handle and in the announcement.
- `onReorder(items)`: every row in the new order. The page keeps the order and saves it (with the UnsavedBar).
- `renderItem(item)`: what a row shows after its number; default the label in `body`.
- `disabled`: a viewer. The numbers stay; there are no handles and nothing moves.

## Anatomy and sizes

- Rows 8px apart: 1px `line` border, `radius-lg`, `surface`, at least 44px high, padding 6px 12px 6px 6px, gap 12px.
- In each row: a 32px handle (three lines, `ink-muted`, a grab cursor), the position in `body` `ink-muted` right aligned in 24px, then the row.
- The row being dragged shows at 50% opacity.

## States

- Resting, dragging (the dragged row faded), read only (no handles).

## Keyboard and screen readers

- Tab reaches each handle, named "Move Shopee TH, position 1 of 3".
- Up and down arrows move the row by one; Home and End move it to the top or the bottom. Focus stays on the moved row's handle.
- Every move is read out: "Shopee TH moved to position 3 of 3."
- Nothing opens, so Escape does nothing here.

## Do / Don't

- Do number the rows; the number is the position members see.
- Do save the order with the UnsavedBar, not on every move.
- Don't hide the handle behind hover.

## Source

- `apps/admin/src/redesign/ui/SortableList.tsx` and its test.
- Drag follows the classic `apps/admin/src/components/offer/TopBrandLandingPreview.tsx` (native drag and drop, no library); the keys follow `apps/admin/src/redesign/ui/RangeToggle.tsx`.
