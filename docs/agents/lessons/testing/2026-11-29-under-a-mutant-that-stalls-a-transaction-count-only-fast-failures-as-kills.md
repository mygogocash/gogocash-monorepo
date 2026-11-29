# Under a mutant that stalls a transaction, count only fast failures as kills

- Lesson: Under a mutant that stalls a transaction (a write conflict retried until jest's limit), later tests' outcomes race the driver's 120 s retry budget against jest's 120 s timeout, and stalled runs leak late events and rows into the next tests; count only fast, deterministic row or answer failures as kills.
- Why: On #7185 M25U, 2 older tests failed in one copy of the spec and passed in the other in the same run.
- Source: #7185 (`notes/reviews/7185-a9c4b7c.md`)
