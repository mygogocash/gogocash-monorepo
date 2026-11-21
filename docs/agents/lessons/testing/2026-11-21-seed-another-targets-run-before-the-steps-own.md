# Seed another target's run before the step's own

- Lesson: For a run or lock table (idempotency key, lock key, status), seed a run of another target and an earlier finished run of the same target before the step's own run, and one second writer between the holder read and the stale sweep.
- Why: On #6846, without those rows the late-outcome write's key, the stale sweep's key, and the lock-holder read's status each dropped with every step green on the answer-only pass.
- Source: #6846 (run and lock seeds), 21 Nov 2026
