# Take main's migration pages and deletions before regenerating rows

- Lesson: After the migration inventory split, a merge of `main` must take `main`'s copy of every generated `docs/migration` file, including the deletions of `call-sites.json` and `stage-1-modules.json`, and then regenerate the `*.rows.jsonl` files.
- Why: Keeping the branch's copy on `#6677`'s first merge of `main` after `#6678` left a stale `stage-1-modules.json` and a stale markdown page that failed `src/audit` ("may be behind the rows").
- Source: #6677, #6678, coordinator notes, 17 Nov 2026
