# Check /tmp/gogocash-heavy/quiet before each mutant so a run does not stall while mutated

- Lesson: Check `ls /tmp/gogocash-heavy/quiet` before applying each mutant under `heavy1`, and stop and restore the file immediately if a `quiet` lock is active.
- Why: A `heavy1` run queued behind another session's `quiet` lock waits with the mutant still applied in the worktree (`#7108` `W3` waited 10 minutes behind `h7108(quiet)`).
- Source: #7108 (`notes/reviews/7108-ad3de9b.md`)
