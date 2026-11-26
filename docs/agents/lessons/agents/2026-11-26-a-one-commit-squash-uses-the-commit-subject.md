# A one-commit squash uses the commit subject unless merge passes subject

- Lesson: Under `COMMIT_OR_PR_TITLE`, a pull request with one non-merge commit plus merges of main squashes with that commit's subject, not the PR title. A retitle never reaches main unless the merge passes `--subject`.
- Why: #7037 landed with its old commit subject.
- Source: #7037 (`notes/lessons-inbox.md`)
