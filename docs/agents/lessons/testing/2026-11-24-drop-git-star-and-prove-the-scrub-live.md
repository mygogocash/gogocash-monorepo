# Prove a GIT_* env scrub live with only GIT_DIR and GIT_INDEX_FILE set

- Lesson: Prove a `GIT_*` environment scrub by running the hook-environment live control with only `GIT_DIR` and `GIT_INDEX_FILE` set (not `GIT_WORK_TREE`) and restoring the old env spread so the control damages the scratch repo (`core.bare` set to `true` or stray commits) while the test passes.
- Why: When `GIT_WORK_TREE` is also set, leaked `git` commands fail with "outside repository" so the control turns red harmlessly; with only `GIT_DIR` and `GIT_INDEX_FILE` (as real git hooks export), #6979's old `...process.env` spread stayed green (91/91) while corrupting `core.bare` and writing into the outer repo.
- Source: #6979 (`notes/reviews/6979-75a2933.md`, `notes/reviews/6979-6239902.md`, `notes/reviews/6979-af737a3-firstpass.md`)
