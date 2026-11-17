# Unchanged migration totals are not a stale-inventory finding in a Part review

- Lesson: A Part that moves model calls updates only the two `docs/migration/*.rows.jsonl` files for that module; `call-sites.md` and `*.totals.json` refresh only at the end of a merge batch, so verify there were no hand edits by running the audit scripts in a copy and diffing `docs/migration`.
- Why: On `#6663` round 2, the `user` row updated from 131 to 130 calls and 9 to 18 moved while totals stayed untouched, and regenerating in a copy gave an identical tree.
- Source: #6663 round 2
