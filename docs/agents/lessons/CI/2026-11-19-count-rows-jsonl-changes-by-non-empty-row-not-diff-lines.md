# Count .rows.jsonl inventory changes by non-empty row with grep -v ^$, not diff lines

- Lesson: Count changes in `docs/migration/mongo-feature-inventory.rows.jsonl` using `grep -v '^$'` per row rather than `git diff --stat` line counts.
- Why: Because `mongo-feature-inventory.rows.jsonl` puts a blank line after every row, one moved row displays as `+2 -2` in `git diff --stat`.
- Source: #6800 (6800-61d7358-firstpass)
