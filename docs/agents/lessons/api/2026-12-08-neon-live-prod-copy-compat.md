# Live production Mongo-to-Postgres copy and Neon proxy TLS invariants

- Lesson: Never assume Mongoose `required: true` or schema field defaults exist on every historical production MongoDB document (`58` prod `users` omit `id_firebase`, legacy `usermycashbacks` stores boolean `false` in `metadata.*At`, `emailotpverifications` omits `failedTotal`, `posthog_person_deletions` omits `error_count`), and never rely solely on `pg_stat_ssl.ssl` against Neon Cloud because its compute proxy terminates `TLSv1.3` before Postgres.
- Why: Blindly mapping those shapes breaks bulk copy mid-flight with `MissingRequiredField` / `InvalidTimestamp` / `NOT NULL` or fails `DB_SSL` pre-cutover checks under valid `sslmode=verify-full`.
- Source: #6425 / #6434 / #6439
