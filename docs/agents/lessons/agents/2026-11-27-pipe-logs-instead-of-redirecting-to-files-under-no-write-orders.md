# Pipe long diffs and logs instead of redirecting to files under write-nothing orders

- Lesson: When a brief says write no file but the verdict (or under a write-nothing order), pipe diffs and long logs through `tail` or `grep` instead of redirecting output to `/tmp` or the scratchpad.
- Why: Redirected outputs left undeletable stray files in `/tmp` or the scratchpad during #6921 (`round2.diff`), #7091 (`/tmp/claude-501-lint-7091.txt`), and #7093 (`/tmp/claude-501/lintci-7093.74219`).
- Source: #6921 (`notes/reviews/6921-9c58456.md`), #7091 (`notes/reviews/7091-87ed9ee.md`), #7093 (`notes/reviews/7093-a75c529.md`)
