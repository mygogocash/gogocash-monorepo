# Leave a directory with cd-or-exit or git -C

- Lesson: Start a multi-command git line with `cd <dir> || exit 1`, or use `git -C <dir>`. A line `cd <dir> && cmd1; cmd2` runs `cmd2` in the start folder when `cd` fails.
- Why: #7030's cheaper check ran `git checkout --detach` in the caller's own worktree after `cd` into a missing check worktree failed. The worktree was restored to its branch.
- Source: #7030 (`notes/lessons-inbox.md`)
