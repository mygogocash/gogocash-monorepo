# Prove git env scrubbing across grandchildren using a PATH git shim and canary

- Lesson: To prove a `git` child and its grandchildren receive a scrubbed environment without pointing `git` at any repo, set a harmless `GIT_`-prefixed canary (such as `GIT_REVIEW_CANARY=1`) on the command only and place a `git` shim first on `PATH` that logs whether it arrived before calling `exec /usr/bin/git`, paired with an unscrubbed control.
- Why: This catches `git` spawns in grandchildren (such as Jest runs inside a proof script on `#6982`), while restoring one `...process.env` spread shows every call carrying the canary even while tests stay green.
- Source: #6982 (`notes/reviews/6982-0951659.md`)
