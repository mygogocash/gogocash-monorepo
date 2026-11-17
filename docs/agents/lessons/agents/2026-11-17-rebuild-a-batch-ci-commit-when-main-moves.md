# Rebuild a batch-CI commit when main moves

- Lesson: A batch-CI commit is valid only for the `main` commit it was built on. If `main` moves before the batch's merges start, close the stale batch PR and rebuild it on the new `main`.
- Why: Batch `#6624` went stale as soon as `main` moved ahead, and had to be closed and rebuilt as `#6630`.
- Source: #6624, #6630, coordinator notes, 17 Nov 2026
