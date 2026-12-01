# Keep numbered REAL_TABLES entries in order

- Lesson: Put the new numbered `REAL_TABLES` block after the last numbered entry, immediately before `daily_checkins`.
- Why: For #7212, placing the block at the top would put 0034 before 0008 after renumbering and fail the order check in the pipeline's `bin/renumber-pr`.
- Source: #7212
