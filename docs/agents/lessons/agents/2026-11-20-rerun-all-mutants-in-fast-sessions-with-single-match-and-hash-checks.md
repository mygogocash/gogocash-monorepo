# Re-run all PR mutants rather than a sample when session.mjs finishes in minutes

- Lesson: When `session.mjs` runs a mutant in ~2 s without disk warnings, re-run all of a PR's mutants rather than a sample, using a job-builder script that verifies each `find` matches once and mutated files hash the same as head.
- Why: On #6821, `session.mjs` ran 107 jobs in under 5 minutes on one `mongod` with no disk warning; the review re-ran 94 jobs and 27 probes with no invalid edit.
- Source: #6821 (6821-a621f2e)
