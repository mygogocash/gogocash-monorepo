# Re-run all PR mutants rather than a sample when session.mjs finishes in minutes

- Lesson: When `session.mjs` runs a mutant in ~2 s without disk warnings, re-run all of a PR's mutants rather than a sample, using a job-builder script that verifies each `find` matches once and mutated files hash the same as head.
- Why: On #6821, re-running all 94 jobs and 27 probes (107 jobs on one `mongod`) finished in under 5 minutes with no invalid edits or disk warnings.
- Source: #6821 (6821-a621f2e)
