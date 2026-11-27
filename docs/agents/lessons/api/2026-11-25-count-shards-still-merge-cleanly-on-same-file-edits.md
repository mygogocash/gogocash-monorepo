# Per-file count shards still merge cleanly to wrong counts on same-file edits

- Lesson: Rely on the byte-compare spec run on the merge result, not git conflicts, when two edits touch the same source file's count shard.
- Why: Count shards merge like the rows they replace: two edits in one source file merge cleanly into a shard whose count is wrong by one.
- Source: #6982 (`notes/reviews/6982-7e09f1a-firstpass.md`)
