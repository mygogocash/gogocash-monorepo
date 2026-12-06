# Assert the schema defaults a cast read carries

- Lesson: When a port answers a cast read, store a row without the defaulted fields and assert each default the read must carry, with `toEqual` on those fields, plus that the as-stored read keeps them missing.
- Why: The next store's tables have no defaults (`docs/migration/postgres-core-mapping.md`). #7387's subset check let a cast without defaults pass, and only the nightly MongoDB specs saw the identity backfill that causes.
- Source: #7387
