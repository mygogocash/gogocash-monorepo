# When a catalog snapshot is the drift guard for a Postgres schema

- Lesson: When a catalog snapshot is the drift guard for a Postgres schema, also dump triggers (pg_trigger), rules (pg_rewrite), row-level security and policies.
- Why: #6748: a migration that added a trigger to withdraws passed every key and drift test (M21).
- Source: #6748 ([6748-6a1aa58])
