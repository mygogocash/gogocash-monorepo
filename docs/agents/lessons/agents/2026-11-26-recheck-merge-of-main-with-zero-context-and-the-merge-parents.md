# Recheck merge-of-main with zero context and the merge's own parents

- Lesson: When `bin/merge-of-main-check` says DIFFERENT, run the two diffs again with `-U0`. It hashes a three-line context diff, so a main edit within three lines of a pull-request hunk prints DIFFERENT although no pull-request line changed. When it exits 1 because current `origin/main` has moved, re-check that merge with its own parents (`git diff --full-index` into `git patch-id --verbatim`), not with today's main.
- Why: #7034, #7038 and #7037 each saw DIFFERENT from context alone. #7037's re-check of an older merge exited 1 once main had moved past it.
- Source: #7034, #7037, #7038 (`notes/reviews/7034-c47daf7-delta.md`, `notes/reviews/7038-21a163b-delta.md`, `notes/reviews/7037-c31a5a7.md`)
