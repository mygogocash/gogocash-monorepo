# Disarm a git-hook reproduction first so leaked commits do not recurse

- Lesson: When reproducing a `GIT_DIR` leak using a git hook that runs the test, make the hook disarm itself first (remove its own file or exit immediately when a sentinel exists) before running the live control.
- Why: If the leaked test commits into the repo whose hook triggers that test, each commit re-fires the hook recursively.
- Source: #6979 (`notes/reviews/6979-75a2933-firstpass.md`)
