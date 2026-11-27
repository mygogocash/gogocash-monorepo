# A corrected title does not replace older commit subjects in the squash body

- Lesson: Under `squash_merge_commit_message: COMMIT_MESSAGES`, a corrected PR title does not reach the older commit subjects that land in the squash body. #7034's title says "widen the Depot build-step sweep", but its first commit still says "close the sweep gaps". Read every `origin/main..<head>` message, and merge with a `MERGE_BODY_FILE` when one claims more than is true.
- Why: #7034's title says "widen the Depot build-step sweep", but its first commit still says "close the sweep gaps".
- Source: #7034 (`notes/reviews/7034-f436dc2-delta.md`)
