# Run Postgres and MongoDB proofs with a private TMPDIR and prove it is empty afterward

- Lesson: Run Postgres or MongoDB proofs with `TMPDIR` pointed at a private directory (followed by the Mongo runner, Jest cache, and temp server helpers) and assert that directory is empty afterward instead of counting entries in shared temp space.
- Why: On 21 Nov (#6878), the shared temp folder already contained 8 `app-chrome-postgres-*` directories and 5 orphaned PostgreSQL 18.7 servers from 17 Nov.
- Source: #6878 (6878-9e3c647.md), 21 Nov 2026
