# Keep a page's "opened here" mark in `history.state`, never in a ref

- Lesson: A page that opens a record under its own query key (a dotted catalog key cannot go in `open`) and steps Back on Close must put the "this entry was pushed by the page" mark in the pushed `history.state` (a new object, never `history.state` itself), not in a component ref. Test Close from the opened entry, after Back then Forward, after a remount, and after a second record rewrote the entry: each time `history.forward()` must bring the record back.
- Why: A ref is lost on Back then Forward and on a remount, so Close rewrote the entry instead of stepping Back and left two identical entries. The kit keeps the same mark in `history.state` for the same reason.
- Source: #6196 review (L1)
