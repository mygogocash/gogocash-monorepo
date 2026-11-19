# Prove a read barrier engages by waiting for one caller too many

- Lesson: Verify a race read barrier actually engages by setting it to wait for one caller too many (such as 3 instead of 2) and confirming both callers stall on its timeout.
- Why: Removing the barrier can still overlap on a path with extra reads before the write (7 of 7 unheld runs still lost the update), whereas `holdingPendingReads(port, 3)` stalled both race tests.
- Source: #6784 (6784-3262814-r2)
