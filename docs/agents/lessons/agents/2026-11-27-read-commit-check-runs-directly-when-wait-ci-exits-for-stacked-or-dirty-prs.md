# Read commit check runs directly when bin/wait-ci exits 4 or 5 on dirty or stacked PRs

- Lesson: When `bin/wait-ci` exits 5 on a stacked PR (whose base is another PR's branch) or exits 4 on a PR conflicting with `main` (note: without `WAIT_CI_BOARD_DRY=1` it also moves the board stage to `updating`), read `commits/<sha>/check-runs` and `bin/depot-gate-check --pr <n> <sha>` directly.
- Why: #6891, #6923, #6925, and #7093 all had green CI check runs on their heads while `bin/wait-ci` exited 4 or 5.
- Source: #6891, #6923, #6925, #7093 (`notes/lessons-inbox.md`, `notes/reviews/6891-eb2831d.md`, `notes/reviews/6923-50d050e.md`, `notes/reviews/6925-442acd6.md`, `notes/reviews/7093-a75c529.md`)
