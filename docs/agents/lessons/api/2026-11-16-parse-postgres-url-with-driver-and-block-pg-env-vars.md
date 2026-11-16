# Parse `POSTGRES_URL` with the driver and refuse `PGOPTIONS` at boot

- Lesson: Read `POSTGRES_URL` with the driver's parser, allow only `sslmode` and `channel_binding`, and build the pool from those checked settings so the raw URL never reaches the driver. When `DATA_STORE=postgres`, refuse `PGOPTIONS` and `PGREPLICATION` (and the other `PG*` session variables the helper refuses) at boot.
- Why: A hand-rolled check let `?ssl%6Dode=require` and a bad `%` escape pass as TLS, and query keys (`statement_timeout`, `options`, `uselibpqcompat`, `host`) override the pool. With `PGSSLMODE` or `PGHOST` set, the URL host and verified TLS must still be the ones used.
- Source: #6597, #6609, #6619 (#6408)
