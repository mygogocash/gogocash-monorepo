# To prove a Mongo boot loads no Postgres code

- Lesson: To prove a Mongo boot loads no Postgres code, load AppModule through the swc require hook at the base and the head and diff require.cache for pg and @prisma packages.
- Why: #6696 passed every DI spec while a Mongo boot began importing pg and @prisma/adapter-pg, and the head failed to load with NODE_PG_FORCE_NATIVE set.
- Source: #6696 ([6696-3349fea])
