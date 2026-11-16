# A hand-built service spec misses a new required port

- Lesson: When a service gains a required port, update every spec that constructs that service by hand, and fail the contract if a page returns another member's rows.
- Why: The first review of #6620 failed because an auth spec built the sign-in service without the new port. The contract also had to fail a page that leaked another member's rows, and an insert that marked every IP verified.
- Source: #6620
