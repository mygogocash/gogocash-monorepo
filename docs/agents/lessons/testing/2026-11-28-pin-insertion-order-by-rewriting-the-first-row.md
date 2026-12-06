# Pin insertion order by rewriting the first stored row

- Lesson: A list test that inserts each row once does not pin `ORDER BY seq`. Until a row is updated, PostgreSQL heap order matches insertion order, so dropping the clause still passes. Rewrite the first row, then expect that row to stay first and to carry the new values.
- Why: On the scheduler-health adapter, dropping `ORDER BY seq` from `listHeartbeats` or `listFlows` returns the rewritten row last, which differs from MongoDB, and every insert-once test still passed.
- Source: #7190
