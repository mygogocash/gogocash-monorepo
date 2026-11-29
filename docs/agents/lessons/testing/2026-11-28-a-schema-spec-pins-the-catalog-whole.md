# A schema spec pins the catalog whole

- Lesson: A schema spec should compare the catalog's column list (name, type, nullability), constraint definitions and primary keys whole in one test, so a dropped column or key fails by an answer and not only by 42703 or in schema-drift.
- Why: In #7228, primary-key drops, timestamptz changed to timestamp under TZ=UTC, and widened CHECKs survived the schema spec until the catalog comparison was added.
- Source: #7228
