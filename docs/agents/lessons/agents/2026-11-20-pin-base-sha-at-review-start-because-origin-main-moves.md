# Pin the base SHA at review start because origin/main moves across shared worktrees

- Lesson: In the shared clone, `origin/main` is a shared ref that other sessions advance mid-review; take the SHA from your first fetch and use explicit SHAs or three-dot diffs with a re-checked merge-base, never `git diff origin/main HEAD`.
- Why: During #6809, #6811, and #6824 reviews, `origin/main` advanced under the session, changing file counts from 45 to 50 and main's commit counts from 5 to 7.
- Source: #6809 (6809-d37e291-r2), #6811 (6811-2d27a10-firstpass), #6824 (6824-7d585fa)
