# A fake transaction commit applies only its staged writes, and a spoiled token rejects every call before any early return

- Lesson: A fake session records each insert and each update's operators and applies them onto a copy of the committed rows at commit, swapping the copy in only when every write applied; it never replaces a collection with the snapshot taken at the start. An adapter method that takes a token reads it (`mongoSessionOf`) before any early answer (nothing to read, optional store missing) and a loader that captured a session reads the token again on each call.
- Why: On #8032 a run that inserted a conversion made `commit()` replace all five collections, so a user committed outside the run vanished. The adapter's early returns and a merge-link loader that kept its session skipped the poisoned token, so a duplicate key swallowed by the caller did not stop later calls.
- Source: #8032 fix round 1
