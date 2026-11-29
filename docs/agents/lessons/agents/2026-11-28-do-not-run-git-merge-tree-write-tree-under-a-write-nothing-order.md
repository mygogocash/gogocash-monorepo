# Do not run git merge-tree --write-tree under a write-nothing order

- Lesson: Under a write-nothing order, read mergeability from GitHub's `mergeable` and `mergeable_state` fields and compare trees with `git diff`; do not run `git merge-tree --write-tree`.
- Why: `git merge-tree --write-tree` writes loose tree objects into the shared repository object store (`#6907` dry merge).
- Source: #6907 (`notes/reviews/6907-eacea9d-mythos.md`)
