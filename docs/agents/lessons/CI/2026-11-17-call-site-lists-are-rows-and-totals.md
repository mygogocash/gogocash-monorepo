# The call-site lists are per-module rows plus totals written on request

- Lesson: A Part runs the plain `npm run audit:call-sites -w gogocash-api`, which writes only `docs/migration/call-sites.rows.jsonl` and `docs/migration/stage-1-modules.rows.jsonl` (one row per module, sorted by name, an empty line between rows). Whole-API totals and pages (`call-sites.md`, `stage-1-modules.md`, `*.totals.json`) are written only by `-- --totals`, by the machine that ends a merge batch, in the last pull request of the batch. If a rows file conflicts, merge main and regenerate with the plain command; never hand-edit.
- Why: The old combined lists held totals and count-sorted tables, so every Part changed the same lines and the second of two open pull requests always conflicted. `apps/api/scripts/prove-inventory-merge.mjs` shows two Parts on different modules, far apart or neighbours, merging cleanly with the guard specs passing.
- Source: #6667
