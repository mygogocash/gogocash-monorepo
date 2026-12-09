# Keep date-pair assertions added during a locked move in a new spec

- Lesson: When an unlock limits an existing test file to construction edits, put the new assertions (for example the exact values of two Date arguments side by side) in a new test-only spec beside it and leave the existing assertions as they were.
- Why: `bin/unlock-check` approves files by path, while the Plan governs what may change inside them. Replacing `expect.any(Date)` with exact dates in the locked spec was a changed assertion hunk that the unlock did not cover.
- Source: #7392 (#6403 Part 12a, the quest media clean-up port, PR B)
