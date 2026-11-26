# Kill the MongoDB session after the last write to prove TransactionPort commit retries

- Lesson: To prove a `TransactionPort` site retries on a commit failure like `withTransaction` without fail points, call `admin.command({ killSessions: [session.id] })` right after its last write and run `main`'s code and the port's in one spec.
- Why: In the #6869 probe, killing the session caused the commit to fail and `fn` to rerun once with one row remaining, identically on `main` and the PR.
- Source: #6869 (6869-a527fe9.md), 23 Nov 2026
