# Update PR body left-unchanged notes and counts when a fix round edits that text

- Lesson: When a fix round edits a paragraph listed under "Considered and left unchanged" in the PR body, remove that note and refresh the body's commit and line counts in the same edit.
- Why: #7081's review (L1) flagged that the PR body contradicted the diff until refreshed before merge.
- Source: #7081 (`notes/reviews/7081-9693331.md`, `notes/lessons-inbox.md`)
