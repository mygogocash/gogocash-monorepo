# Land only one PR per merge window that edits a generated count line

- Lesson: In one merge window, land only one PR that edits a generated count line in `docs/migration/tx-sites.md`, and give every other such PR an update round (`merge main` and `bin/merge-main-regen`) after the first lands.
- Why: Two PRs making the same edit to a count line (`Unresolved | 74` to `75` in #6952, #6939 and #6961) merge without conflict under `git merge-tree`, leaving the committed count stale (`75` instead of `76`) so `transaction-inventory.spec.ts` fails on the next PR.
- Source: #6939, #6952, #6961 (coordinator inbox)
