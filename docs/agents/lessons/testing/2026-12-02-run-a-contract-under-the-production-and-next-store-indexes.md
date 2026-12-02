# Run a shared contract under production's indexes and the next store's before pinning an outcome that depends on a unique index

- Lesson: Before a contract case expects a second row, or any outcome that only a missing unique index allows, build production's index list (and the next store's migration) in the contract's real-database leg and the same uniqueness in its stand-in, and run the leg once under that set.
- Why: #7387's upsert case expected a second row under one `conversion_id`; it passed only because the test database built the schema's plain `conversion_id` index, while production and the Postgres migration both make it unique, so the contract bound the next store to the outcome the service's key exists to prevent.
- Source: #7387
