# A step named for a branch behind a read stores its row after that read

- Lesson: When a branch is reached only after an earlier read misses a row (the winner of a duplicate key, a create that fails beside an existing account), a row seeded before the call is found by that read, and the step records the earlier branch. Store the row from inside the call, in a wrapper around the write that follows the read, and let the real write meet the server's own error. Add a step whose write fails for another reason beside the same row, so that the duplicate test itself has an answer.
- Why: On #6918 step 75 was named for the winner branch and recorded the existing-account branch, the same as step 52. No step had a create that failed for another reason beside a same-firebase account either, so removing the `code !== 11000` rethrow changed only the command log.
- Source: #6918
