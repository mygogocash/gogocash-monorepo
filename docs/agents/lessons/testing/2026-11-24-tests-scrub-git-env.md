# Tests that spawn git must scrub GIT_* first

- Lesson: A test or gate that spawns git has to pass an environment with every GIT_* key removed. Inherited GIT_DIR makes git init rewrite the shared clone and set core.worktree.
- Why: On 23 Nov and 24 Nov a leaked GIT_DIR wrote core.worktree into the shared clone config, so every worktree used a scratch folder as its work tree.
- Source: follow-up to #6979
