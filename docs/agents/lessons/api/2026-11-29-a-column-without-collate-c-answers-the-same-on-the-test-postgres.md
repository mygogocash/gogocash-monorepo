# On the test PostgreSQL a column without COLLATE "C" answers the same, so read each collation by name

- Lesson: `startTestPostgres` runs `initdb -E UTF8 --locale=C`, so the throwaway server's default collation already compares bytes. A column that loses `COLLATE "C"` gives every query there the same answer: equality, order, `lower()` and every unique key. In a schema spec, read each column's collation by name (`pg_attribute.attcollation` joined to `pg_collation`: `C`, not `default`), so a mutant that drops one fails a named test as well as the drift snapshot.
- Why: In #6417 Part 2a, eight mutants that each dropped `COLLATE "C"` from one `user_admins` column changed no stored row and no refusal. Only the catalog test failed, with `collation` expected `C` and received `default`. The columns carry it for a server whose default collation folds case, which the specs never run on.
- Source: #6417 (Part 2a; its pull request had no number yet when this was written)
