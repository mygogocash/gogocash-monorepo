# Prove env pins by running the suite with disruptive values on the exact variable name

- Lesson: Run a recorded suite once with each pinned environment variable set to its disruptive value, and verify you pinned the exact variable name the production code reads.
- Why: #6890 pinned `MAINTENANCE_WRITES_FROZEN` (which has no reader) instead of `MAINTENANCE_WRITES_FROZEN_ENABLED`; testing the real name failed steps 13, 51, 69, and 79.
- Source: #6890 (`notes/reviews/6890-559c91b.md`)
