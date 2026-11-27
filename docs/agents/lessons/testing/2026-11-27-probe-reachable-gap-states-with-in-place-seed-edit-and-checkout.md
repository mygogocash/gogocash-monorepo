# Prove a gap state is reachable by editing one step's seed in place in probe mode

- Lesson: Without creating a new recording file, verify a missing state is reachable by editing one step's seed in place, running that step alone in full probe mode, then restoring with `git checkout` and checking the blob hash.
- Why: Used on #6905 re-check 3 (step 68 seeded with a second rollback) to prove head applies generation 2 while OWN7 refuses and OWN9 hits E11000.
- Source: #6905 (`notes/reviews/6905-3ff6220.md`)
