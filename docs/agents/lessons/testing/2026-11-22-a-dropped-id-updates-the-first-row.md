# A dropped id updates the first matching row

- Lesson: `updateOne` without a sort writes one document. A decoy that matches every other predicate but is inserted after the real row never changes, so the changed-row effect stays the same and only the command log shows the missing `_id`. Insert that decoy first, and record it after the step. A dropped id then updates the decoy and the row effect fails. Set the step clock before seeding and restore `process.env` afterwards, and run the step alone.
- Why: Send and claim recordings held the thread id, the failed-claim id, and the mark id only in the command log. The first matching row was the real one, so a weaker filter wrote the same document.
- Source: #6894
