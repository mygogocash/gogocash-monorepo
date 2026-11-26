# depot ci run trials share one concurrency group

- Lesson: A `depot ci run` reports event `api` and ref `refs/heads/main` whatever the local branch (CLI 2.103.10 sends the branch; the run still sees main), so trials of a workflow whose concurrency group is per ref, with `cancel-in-progress`, cancel each other, and would cancel a real run on main. Run such trials one at a time, or give a scratch copy (in a git-ignored folder inside the worktree) a group of its own.
- Why: Three #6768 trials started a minute apart from three local branches; the first two had every shard cancelled right after their plan jobs finished, and the plan logs showed `event api, ref refs/heads/main` for all of them.
- Source: #6768 item 1 step (a), 21 Nov 2026
