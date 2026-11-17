# Bound forced replSetStepDown with maxTimeMS and test behind a 70s fsyncLock

- Lesson: Bound any forced `replSetStepDown` with `maxTimeMS` below the client's socket timeout whenever its step-down period exceeds 60 seconds, and test it behind an `fsyncLock` held for 70 seconds.
- Why: On `#6603` round 3, `mongod` 8.3.7 aborted itself (`fassert 5675600`, `fassertOnLockTimeoutForStepUpDown 60`) after waiting 60 s for the RSTL, and the 3,600 s default hit that path after printing `release hold: ok`.
- Source: #6603 round 3
