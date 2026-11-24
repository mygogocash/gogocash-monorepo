# Throw TransientTransactionError on first commitTransaction to pin rollback of the last write

- Lesson: To pin rollback of the final write in a transaction, inject a failure after it—such as a session whose first `commitTransaction` throws `TransientTransactionError`.
- Why: In #6918, `QuestOutbox` insert lost its session with no change to the response or rows, visible only in the command log's session tag.
- Source: #6918 (6918-c413b75.md), 23 Nov 2026
