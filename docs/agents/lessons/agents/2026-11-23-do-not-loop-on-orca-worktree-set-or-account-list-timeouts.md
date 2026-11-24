# Try orca worktree set and orca account list at most twice when the runtime times out

- Lesson: `orca worktree set` and `orca account list` can time out waiting for the Orca runtime to respond. Try once at the start and once at the end, never loop on timeouts, and note any missing checkpoint in the verdict.
- Why: During the #6883 review, both `in-review` checkpoint attempts and `orca account list` timed out waiting for the Orca runtime.
- Source: #6883 (6883-4f729bc.md), 23 Nov 2026
