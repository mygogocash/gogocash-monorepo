# Add side-effect collections to the command log and changedRowsIn with pattern decoys

- Lesson: When production writes to a collection the spec does not watch (such as `QuestOutbox`), dropping the write is visible only via `ObjectId.index` counter shifts; add it to the command log and `changedRowsIn`, seed legacy rows in `prepare`, and add pattern-width decoys.
- Why: In #6902, dropping the `QuestOutbox` write (I7b, I11) only failed at step 37 via an ObjectId shift, while step 32 left L2, L3, O2–O4 surviving and A2–A5 command-log-only.
- Source: #6902 (6902-9908266.md, 6902-eba595d.md), 23 Nov 2026
