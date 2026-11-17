# An outside sweep can delete the session worktree

- Lesson: Treat local worktrees as disposable. The remote branch is the durable copy. If a reviewer says its worktree vanished, check that the cited test runs finished before the deletion. A session worktree is recreated with the thread's last branch after a sweep or a deliberate git worktree remove. Do not keep deleting it once the PR is squashed.
- Why: On 9 Nov 2026 a worktree-delete sweep run from outside the session cut the worktree list to 3: live review worktrees, the running session's own worktree (the working directory fell back to home), an old session worktree, and local branches. Nothing was lost because every commit had been pushed.
- Source: #5954
