# Run read-only review mutations, audits, and replays in a .git-free APFS or archive copy

- Lesson: In a read-only review that may not add worktrees or edit tracked files, copy the tree into the scratchpad via `cp -c -R` (removing `.git`) or `git archive origin/main ... | tar -x` with donor `node_modules` copied in, `diff -r` it against the worktree before starting, run mutants, `audit:*` generators, RED stubs, or empty-folder `RECORD_RESPONSES=1` replays there, and confirm the reviewed worktree stays clean.
- Why: Mutating or generating files in the reviewed worktree breaks the read-only review rule, while a `.git`-free clone costs minimal disk and keeps pre-move replays and empty-folder re-records isolated.
- Source: #6795 (6795-c022a57-firstpass), #6796 (6796-3b0e751-firstpass), #6810 (6810-99b5be0-firstpass)
