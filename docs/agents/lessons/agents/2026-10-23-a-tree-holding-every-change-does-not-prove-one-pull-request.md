# A tree holding every change does not prove one pull request

- Lesson: Splitting one worktree into several pull requests needs a WIP commit, then `git switch -c --no-track origin/main` and a checkout of only that pull request's paths.
- Why: The pre-push gate tests the working tree, so a tree that still holds every change proves the sum, not one pull request. Do not edit the tree while the gate runs.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
