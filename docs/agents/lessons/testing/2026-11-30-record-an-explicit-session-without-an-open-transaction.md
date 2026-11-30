# Record an explicit session without an open transaction

- Lesson: When moving a method that accepts an optional MongoDB session, record an explicit session without an open transaction alongside the transaction and no-session cases. Compare the insert command's logical session ID with the caller's session in memory, and record only the boolean result.
- Why: `mongoTokenFor` requires an open transaction. An explicit idle session can still own the write and delay an `ended` listener. The existing wire recorder strips session IDs, so it cannot distinguish the caller's idle session from a driver-created session.
- Source: #6402 (Part 3, PR A)
