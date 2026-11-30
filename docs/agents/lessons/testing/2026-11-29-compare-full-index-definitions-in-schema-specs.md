# Compare full index definitions in schema specs

- Lesson: Use `pg_get_indexdef` to pin indexed columns and their order when a schema spec checks an index.
- Why: A wrong-column index in #7213 kept the name and flags and failed only in the drift snapshot.
- Source: #7213
