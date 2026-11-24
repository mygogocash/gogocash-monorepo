# Require every merge proof to include a failing baseline control

- Lesson: Pair every merge-conflict or clean-merge proof with a control run on `main` (or the pre-fix code) that fails in the exact failure mode being prevented.
- Why: On #6979 first pass, running the two merge probes on `main` with the old generator merged cleanly and committed 59/83 counts instead of the true 60/84.
- Source: #6979 (`notes/reviews/6979-af737a3-firstpass.md`)
