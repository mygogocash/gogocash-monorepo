# Build recorded step call labels from constants, never variables mutated in prepare

- Lesson: Build each `replay(name, call, run, prepare)` step's `call` label from constants rather than variables set in `prepare` (since `call` evaluates before `prepare`), and verify step isolation by running every step alone with `jest -t '<name>$'`.
- Why: In #6902, steps 15, 16, 18, and 19 passed `issuedCredentialId` in `call`, recording the neighbor step's id and failing when run alone.
- Source: #6902 (6902-eba595d.md), 23 Nov 2026
