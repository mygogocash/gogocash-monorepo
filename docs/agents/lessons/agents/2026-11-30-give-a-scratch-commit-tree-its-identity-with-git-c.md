# Give a review's scratch commit-tree its identity with git -c, not GIT_ variables

- Lesson: Give a review's scratch `git commit-tree` its identity with `git -c user.name=review -c user.email=review@example.invalid`, not with inline `GIT_AUTHOR_*` or `GIT_COMMITTER_*` variables.
- Why: Review briefs say to run git with every `GIT_*` variable unset, and in #7327 the inline identity was the session's only `GIT_*` use.
- Source: #7327 (binding review, session notes)
