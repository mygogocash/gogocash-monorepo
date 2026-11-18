# Read a PL/pgSQL error's code from meta.driverAdapterError.cause.originalCode, not sqlStateOf

- Lesson: Read a PL/pgSQL error's code from meta.driverAdapterError.cause.originalCode, not sqlStateOf.
- Why: SqlStateOf drops SQLSTATE class P0: P0001 matches the Prisma pattern ^P[0-9]{4}$, so a trigger-raised error reads as having no SQLSTATE (#6743 review).
- Source: #6743 ([6743-3e01938])
