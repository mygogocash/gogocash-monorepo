# Compare a stacked PR's own diff above its squashed parent head by patch-id

- Lesson: After stacked PR A squash-merges, verify PR B's update-main merge by comparing `git diff <PR A head> <old PR B head>` against `main..<new head>` (outside `docs/migration` and the lint list) by `patch-id`, and pre-check with a trial `git merge-tree`.
- Why: `merge-of-main-check` reads `DIFFERENT` after PR A squash-merges because the old head's merge-base with `main` still includes PR A's pre-squash changes.
- Source: #6891 (`notes/lessons-inbox.md`)
