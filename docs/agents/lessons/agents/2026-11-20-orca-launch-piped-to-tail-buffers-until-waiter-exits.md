# Do not pipe orca-launch into tail when you need immediate launch output

- Lesson: `orca-launch` piped into `tail` shows nothing until the waiter exits (`tail` prints at end of input); to confirm a launch's seat and model at once, read the newest session log for its `claude-profiles` id, or launch without the `tail`.
- Why: The two #6828 review launches showed empty output while they ran.
- Source: #6828, coordinator notes, 20 Nov 2026
