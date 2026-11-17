# Check that a statement after the callback ran, and read COMMIT's reply tag

- Lesson: Prisma 7.10.1 sends the requests one interactive transaction makes in the same tick as one batch, stops at the first that fails, and resolves the rest with `undefined` without sending them. After the callback returns, treat an `$executeRaw` result that is not a number as a statement that never ran, and reject the run. PostgreSQL answers COMMIT on a failed transaction with the tag `ROLLBACK` and no error, and Prisma reports that as a commit: read the reply tag of Prisma's own COMMIT and reject when it is `ROLLBACK`.
- Why: In #6725's review, a failing INSERT the callback started without awaiting made Prisma skip `RESET ALL`. The server answered COMMIT with ROLLBACK, and `run` resolved with nothing committed, where N1 had rejected the same callback.
- Source: #6725 fix round 1 (from #6725's review, finding 1)
