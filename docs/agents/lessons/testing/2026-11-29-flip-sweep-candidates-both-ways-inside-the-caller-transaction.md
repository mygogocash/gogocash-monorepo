# Flip sweep candidates both ways inside the caller transaction

- Lesson: Before a transactional sweep, use the caller's session to move one stored row into the candidate set and another out of it. Assert the returned rows and their saved metadata on that session, then abort and check the committed rows.
- Why: A rollback case starting from committed rows passed when the sweep dropped the read session on both stores. A row made available inside the transaction could still be hidden by the final write while losing the reason that makes it eligible for auto-return.
- Source: #6896, fix round 2 (M2)
