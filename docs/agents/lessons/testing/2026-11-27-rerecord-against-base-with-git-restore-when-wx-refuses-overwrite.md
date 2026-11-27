# Re-record new recordings in place against base via git restore and checkout

- Lesson: When a PR adds new recordings and you must re-record them cleanly under a no-removal order, run `git restore --source=<base> --worktree -- <folder>`, run `RECORD_RESPONSES=1`, check `git status --porcelain`, and restore with `git checkout -- <folder>`.
- Why: The stock recorder uses `flag: 'wx'` and never overwrites an existing file, so "the recorder's overwrite mode" does not exist and `rm` is forbidden (#7091).
- Source: #7091 (`notes/reviews/7091-87ed9ee.md`)
