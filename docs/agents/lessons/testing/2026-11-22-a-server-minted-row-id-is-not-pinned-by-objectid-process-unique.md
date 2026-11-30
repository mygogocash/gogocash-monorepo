# A server-minted row id is not pinned by ObjectId.PROCESS_UNIQUE

- Lesson: When a recording snapshots rows, drop `_id` values the server minted. Pinning `Types.ObjectId.PROCESS_UNIQUE` and `index` only affects ids the client constructs: a driver or Mongoose insert that omits `_id` gets a client id, and that id is pinned. A row that an upsert inserts gets its `_id` from mongod, and that id changes on every run, so the replay fails.
- Why: The quest-task award recordings matched commands and frozen timestamps, then failed replay on `points._id` and `quest_task_progress._id`, which upserts insert. The spec's `storedRow` drops every id that is not seeded, the pinned client ids of ingestion and contribution rows included, so those ids are not compared.
- Source: #6403, #6901
