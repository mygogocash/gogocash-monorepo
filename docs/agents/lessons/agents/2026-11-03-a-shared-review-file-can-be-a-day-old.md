# A shared review file can be a day old

- Lesson: Trust the PR's "Fresh-context review, round N" comments, and the review file's mtime. A scratch review file is shared by every PR on that card, and a dead reviewer may not have written it.
- Why: On 3 Nov, #4263's review-r1 file was from the first PR and a day old. One card had six PRs, so the shared file was the wrong round.
- Source: #4263
