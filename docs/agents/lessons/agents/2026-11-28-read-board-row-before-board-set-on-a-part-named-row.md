# Read the board row before running bin/board-set on a Part-named row

- Lesson: Read an existing board row before calling `bin/board-set` on a row named after a Part, and pass `--create` for a new row rather than silently overwriting an existing one.
- Why: Board rows are named in planning order, so `build-6468-p9b` belonged to #6910 (Part 9a); running `bin/board-set` on it without `--create` silently rewrote #6910's existing `done` row so its history showed `done -> building`.
- Source: #6910 (`notes/lessons-inbox.md`, T3 28 Nov note on row `build-6468-p9b`)
