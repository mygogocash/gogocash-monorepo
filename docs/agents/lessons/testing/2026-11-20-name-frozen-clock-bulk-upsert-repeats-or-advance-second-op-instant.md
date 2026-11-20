# Name frozen-clock bulk upsert repeats accurately or advance the second op's instant

- Lesson: Under a frozen clock, a bulk upsert with a repeated word reports `existing: 0` because the second `$set: { updatedAt }` writes the same instant and modifies nothing; name such a step for the frozen instant or add a step with a later instant.
- Why: On #6816, step `213-word-repeated-in-the-list-is-added-once` pinned `{ imported: 1, existing: 0 }` while the PR text said 'counts once', whereas a live clock can report `existing: 1`.
- Source: #6816 (6816-7bc9f26)
