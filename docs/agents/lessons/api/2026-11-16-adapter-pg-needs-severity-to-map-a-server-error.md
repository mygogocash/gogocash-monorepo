# adapter-pg maps a server error only when severity is kept

- Lesson: Keep pg's fixed `severity` word and the constraint name on a redacted driver error. `@prisma/adapter-pg` 7.10.1 maps a server error only when `code`, `message` and `severity` are strings, and it reads the constraint name from `constraint`. Never keep `detail`: a value such as `Key (email)=(...)` is a row.
- Why: Dropping `severity` makes `isDriverError` false, so the adapter rethrows the plain error. Prisma then has no `DriverAdapterError`, and the constraint name is no longer in `cause.constraint.index`. A pool test that only checks `.code` still passes.
- Source: #6629
