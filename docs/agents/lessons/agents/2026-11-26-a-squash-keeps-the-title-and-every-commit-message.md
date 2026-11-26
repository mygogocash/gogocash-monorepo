# A squash keeps the title and every commit message

- Lesson: A text fix must cover the pull-request title and every commit message. This repo squashes with `COMMIT_OR_PR_TITLE` and `COMMIT_MESSAGES`, so the title becomes main's subject and every commit message lands in main's body. Under `COMMIT_MESSAGES`, retitling does not change older commit subjects. A pull request with one non-merge commit plus merges of main squashes with that commit's subject, not the title, unless the merge passes `--subject`. Retitle, and merge with `MERGE_BODY_FILE`, when an early message overclaims.
- Why: #7031's delta re-check failed on a title and a first commit message the text fix had missed. #7034's corrected title did not replace its first commit subject. #7037 landed with its old commit subject.
- Source: #7031, #7034, #7037 (`notes/lessons-inbox.md`, `notes/reviews/7034-f436dc2-delta.md`)
