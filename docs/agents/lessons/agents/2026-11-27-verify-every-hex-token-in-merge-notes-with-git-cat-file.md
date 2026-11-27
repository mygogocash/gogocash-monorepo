# Verify every hex SHA token in merge notes and squash bodies with git cat-file -e

- Lesson: Before launching a merge, extract every 7-to-40 character hex token from the merge note and squash body and verify it with `git cat-file -e`.
- Why: A guessed or typoed short SHA (`fc59b923d6` for `fc59b923de`) stopped #6921's first merge run at step 3, repeating an earlier #6931 stop.
- Source: #6921, #6931 (`notes/lessons-inbox.md`)
