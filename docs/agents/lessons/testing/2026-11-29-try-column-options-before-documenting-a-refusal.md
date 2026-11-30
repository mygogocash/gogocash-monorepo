# Try column options before documenting a refusal

- Lesson: Before claiming PostgreSQL refuses a column option, run the proposed CREATE TABLE against the target version and capture the actual result.
- Why: PostgreSQL 19 accepted `text[] COLLATE "C"` in #7225 even though the original migration text said it would raise `0A000`.
- Source: #7225
