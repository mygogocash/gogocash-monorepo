# Read a spend ledger inside the job that holds the concurrency slot

- Lesson: When a job spends against a cap and a `concurrency` group serialises it, read the ledger in that same job, after it has the slot. Do not move the read to an earlier job to keep untrusted text away from a credential. Keep it where it is, and prove with a test that the step runs fixed commands on fixed paths.
- Why: A job outside the group runs at dispatch time, so every queued run reads the ledger before the runs ahead of it have spent. With N runs queued, the last one misses N-1 reviews, and a reserve sized for one unposted review no longer holds the cap.
- Source: #6969 (round 3), 23 Nov 2026
