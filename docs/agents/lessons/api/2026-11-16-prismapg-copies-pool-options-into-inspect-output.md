# Wrap or redact `PrismaPg` before wiring it

- Lesson: Wrap or redact a `PrismaPg` adapter factory and the Prisma client before wiring them, so inspect output does not print connection settings.
- Why: `new PrismaPg(pool)` copies `pool.options` into its config, so `util.inspect` and `JSON.stringify` of the adapter factory, and `util.inspect` of the Prisma client, print host, user and database (not the password).
- Source: #6621 (#6408, #6629)
