# Compare sharded coverage joins row-by-row with main's table by name suffix

- Lesson: To prove a sharded coverage join matches one unsharded run, compare the join's per-file coverage table row by row with `main`'s single-job log on the same API tree, matching truncated names and line lists by suffix.
- Why: Comparing summary totals alone is weaker than verifying every file row (matching all 2,496 rows on `#6994`).
- Source: #6994 (`notes/reviews/6994-a885155.md`)
