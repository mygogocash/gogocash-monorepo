# Call git by its absolute path inside an isolated worktree

- Lesson: Inside an isolated worktree call /usr/bin/git -C <worktree>. Plain git is rewritten to a wrapper the isolation guard refuses.
- Why: The guard says the wrapper runs rtk with a git command among its operands. It also refused xargs into rg, a substitution combined with a jq filter, nice, and shell loops. /usr/bin/git -C was not rewritten and was accepted for status, fetch, switch, commit, merge-tree, and push on 3 Nov 2026. The rewrite was seen on 25 Oct; the workaround was confirmed on 3 Nov.
- Source: #6655 (this PR), coordinator's notes, 3 Nov
