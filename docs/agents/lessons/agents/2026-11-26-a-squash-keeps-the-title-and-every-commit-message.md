# A squash keeps the title and every commit message

- Lesson: A text fix round must cover the PR title and every commit message. This repo squashes with `COMMIT_OR_PR_TITLE` and `COMMIT_MESSAGES`, so a multi-commit PR's title becomes main's subject and every commit message lands in main's body, where nothing can correct it later. Retitle the PR and merge with `MERGE_BODY_FILE` (`bin/merge-nocard` passes `--body-file`) when an early commit message overclaims.
- Why: #7031's delta re-check M1 found a title and an early commit message a text fix had missed.
- Source: #7031 (`notes/lessons-inbox.md`)
