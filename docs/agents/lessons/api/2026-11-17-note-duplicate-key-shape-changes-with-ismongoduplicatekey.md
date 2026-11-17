# Document or preserve duplicate-key shape changes when switching to isMongoDuplicateKey

- Lesson: When a move replaces `code === 11000` with `isMongoDuplicateKey`, either note the broader behavior in the PR body or keep the exact error check, because `isMongoDuplicateKey` also accepts `11001` and `writeErrors` entries.
- Why: A synthetic probe on `#6663` showed codes `11001` and `writeErrors` returning HTTP 409 on the PR head where `main` rethrew the raw error.
- Source: #6663
