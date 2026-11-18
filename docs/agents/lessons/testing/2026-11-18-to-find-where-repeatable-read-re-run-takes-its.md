# To find where a REPEATABLE READ re-run takes its snapshot

- Lesson: To find where a REPEATABLE READ re-run takes its snapshot, read a row the other transaction updated, inside the re-run right after the barrier: the old value means an earlier statement (such as the adapter's) took the snapshot.
- Why: The probe read 0 on main's adapter and 1 at #6690's head, which located F4 without guessing at statement order.
- Source: #6690 ([6690-9cb9560])
