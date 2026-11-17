# Test connection drop after COMMIT is sent in transaction adapters

- Lesson: Never let a transaction adapter retry a run whose `COMMIT` was already sent and whose reply was lost (the outcome is unknown), and write a test that drops the connection specifically after `COMMIT` is sent.
- Why: Killing the backend before `COMMIT` tests an aborted transaction and does not cover a lost reply after `COMMIT`, where retrying risks double-applying the transaction.
- Source: #6621
