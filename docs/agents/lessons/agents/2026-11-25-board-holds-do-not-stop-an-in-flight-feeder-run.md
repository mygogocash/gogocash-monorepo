# Re-read board holds before handover because holds miss in-flight feeder runs

- Lesson: Do not rely on a board-row hold (`blocked`, plus `next`) to stop an already-running feeder until the feeder re-reads the row right before handover or the merger refuses rows with `blocked` set.
- Why: On `#6893`, a feeder run started at 16:20 never re-read a 16:33 hold and handed the PR to the merger at 16:36, merging at 16:39 against the orchestrator's timing.
- Source: #6893 (`notes/lessons-inbox.md`)
