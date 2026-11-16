# A high load average can be indexing, not agents

- Lesson: On a Mac that is indexing new worktrees, read per-process CPU before treating load average as a reason to hold a lane.
- Why: On 29 Oct 2026, with no agents running, indexing held the 1-minute load near 29 while about 11 of 18 cores sat idle. A lock that waited on raw load therefore never opened its later slots. Two days earlier, two install-and-test lanes had pushed that load to 26 to 36.
- Source: #4349
