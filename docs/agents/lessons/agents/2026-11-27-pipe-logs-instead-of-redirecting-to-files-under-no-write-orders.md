# Pipe logs instead of redirecting to files under no-write and no-removal orders

- Lesson: Under a write-nothing brief or no-removal order, pipe long diffs and logs through `grep`/`tail` or send control output to `/dev/null` rather than redirecting to `/tmp` or scratch files (in zsh, `>/dev/null 2>file 2>&1` still writes `file` via `MULTIOS`).
- Why: Redirected outputs left undeletable stray files in `/tmp` or scratchpads during #6910, #6916, #6921, #6931, #7091, and #7093.
- Source: #6910, #6916, #6921, #6931, #7091, #7093 (`notes/reviews/7093-a75c529.md`)
