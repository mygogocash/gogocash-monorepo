# A server-minted row id is not pinned by ObjectId.PROCESS_UNIQUE

- Lesson: When a recording snapshots rows, drop `_id` values the server minted. Pinning `Types.ObjectId.PROCESS_UNIQUE` and `index` only affects ids the client constructs. An insert that omits `_id` gets one from mongod, and that id changes on every mongod process, so the replay fails.
- Why: The quest-task award recordings matched commands and frozen timestamps, then failed replay on `points._id` and `quest_task_progress._id` because those ids were minted by the server.
- Source: #6403
