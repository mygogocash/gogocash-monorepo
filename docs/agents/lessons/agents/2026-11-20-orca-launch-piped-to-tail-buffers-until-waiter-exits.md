# Do not pipe orca-launch into tail when you need immediate launch output

- Lesson: Because `tail` prints only at end of input, `orca-launch` piped into `tail` shows nothing until the waiter exits; launch without `tail` or read the newest session log for its `claude-profiles` label to confirm seat and model at once.
- Why: The two #6828 review launches showed empty output while running because they were piped into `tail`.
- Source: #6828, coordinator notes, 20 Nov 2026
