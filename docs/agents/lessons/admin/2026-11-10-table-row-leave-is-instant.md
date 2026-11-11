# a table row leave is instant

- Lesson: A row that leaves a DataTable is removed in the same paint. Do not keep it mounted for an exit animation, and do not animate its height. Opacity and transform are the only motion, and they cannot run on a row that has left the flow without shifting the rows under it and the scroll position.
- Why: M4 tried to fade a leaving row. Holding the row until the fade ends, or animating height, moves everything below it. The scroll position jumps. Leave stays instant. Enter still rises on the kit spring, capped at the fifth row.
- Source: #5709 (M4)
