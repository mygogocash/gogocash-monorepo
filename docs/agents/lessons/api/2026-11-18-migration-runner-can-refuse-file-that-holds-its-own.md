# A migration runner can refuse a file that holds its own COMMIT or ROLLBACK without parsing SQL

- Lesson: A migration runner can refuse a file that holds its own COMMIT or ROLLBACK without parsing SQL: read pg_current_xact_id() after BEGIN and compare pg_current_xact_id_if_assigned() before the record insert.
- Why: #6736 records a file that ends in ROLLBACK as applied while its table does not exist.
- Source: #6736 ([6736-35115e9])
