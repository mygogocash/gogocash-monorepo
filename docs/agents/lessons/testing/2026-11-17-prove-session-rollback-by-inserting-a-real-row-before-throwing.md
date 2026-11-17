# Prove session rollback by inserting a real row before throwing

- Lesson: A rollback test whose writer fails anyway (such as writing to a view) proves only the epoch; add a test whose writer inserts a real row using the session and then throws, and assert the row is absent afterward.
- Why: In `#6664`, a writer handed no session at all passed every real-Mongo rollback test until a real-insert-then-throw test was added.
- Source: #6664
