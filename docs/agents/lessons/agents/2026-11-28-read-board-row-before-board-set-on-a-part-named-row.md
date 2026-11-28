# Read the board row before running bin/board-set on a Part-named row

- Lesson: Read an existing board row before calling `bin/board-set` on a row named after a Part, and pass `--create` for a new row rather than silently overwriting an existing one.
- Why: Board rows are named in planning order (`build-6468-p9b` was `#6910`, Part 9a), so calling `bin/board-set` without `--create` silently rewrote the `done` row and changed its history to `done -> building`.
- Source: #6910 (`notes/lessons-inbox.md`)
