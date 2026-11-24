# Run a branchless merge proof with temporary GIT_INDEX_FILE and merge-tree

- Lesson: Run a merge proof without creating refs, hooks or pushes by building each side with a temporary `GIT_INDEX_FILE`, `git write-tree` and `git commit-tree`, merging via `git merge-tree --write-tree --name-only`, and checking out only differing paths into the review worktree.
- Why: Creating branches in the shared repository or touching the main checkout risks hook recursion and cross-worktree contamination.
- Source: #6979 (`notes/reviews/6979-75ebcd6.md`)
