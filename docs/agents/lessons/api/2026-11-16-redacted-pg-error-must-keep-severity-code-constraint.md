# A redacted `pg` error must keep `severity`, `code`, and `constraint`

- Lesson: When redacting a `pg` error, keep `severity`, `code`, and `constraint`, and drop `detail` (which can hold row values).
- Why: `@prisma/adapter-pg` 7.10.1 maps a server error only when `severity` is present; without `severity`, Prisma never produces `P2002`, `P2010`, or `P2034`. Proven on PostgreSQL 18.
- Source: #6629
