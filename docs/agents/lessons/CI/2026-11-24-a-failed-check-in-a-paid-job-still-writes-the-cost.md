# A failed check in a paid job still writes the cost

- Lesson: When comments are the spend ledger, the job that posts must write a ledger entry on every path after a paid call: a failed re-check, a stale head, a refused verdict. Carry the cost in its own small file, validate it on its own, and count a missing or unreadable cost at the per-review maximum.
- Why: The post job posted nothing when its re-check of the artifact failed, so that review was missing from the ledger and the daily cap was under-counted by up to one review. With the cost alone in `summary.txt`, a verdict file that fails a check no longer takes the cost with it.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3, decision 2)
