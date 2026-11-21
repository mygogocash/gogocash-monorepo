# Compare added and removed lines when a patch-id moves

- Lesson: A merge of main can change the patch-id a merge-of-main check compares when another change adds lines next to the PR's own lines. Compare each file's added and removed lines. The fallback stops if any changed line differs.
- Why: On #6837 the diff was refused as not IDENTICAL because #6835's providers landed next to its own in admin.module.ts, while its added lines were byte-identical.
- Source: #6837 (patch-id), 21 Nov 2026
