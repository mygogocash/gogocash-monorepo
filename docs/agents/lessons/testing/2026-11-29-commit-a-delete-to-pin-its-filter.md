# Commit a delete to pin its filter

- Lesson: Pair a rollback case that pins transaction membership with a committed delete and an unrelated decoy that pins filter scope.
- Why: The #7259 aborted step exposed the filter only in command text. The committed step exposed the wrong delete through the missing decoy row.
- Source: #7259
