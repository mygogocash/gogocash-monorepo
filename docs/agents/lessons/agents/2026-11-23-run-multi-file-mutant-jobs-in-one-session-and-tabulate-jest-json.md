# Support multi-file spec arrays in session.mjs and tabulate every failing file from Jest JSON

- Lesson: Allow `Array.isArray(job.spec) ? job.spec : [job.spec]` in `session.mjs` so one `mongod` session can run many spec files per mutant job, and tabulate every failing file per column from the per-job Jest JSON instead of stopping at the first failure.
- Why: In the #6891 review, one `session.mjs` session ran 36 mutant jobs over 26 spec files in 3 minutes 17 seconds, avoiding 36 separate `test:mongo` startups.
- Source: #6891 (6891-10505fe.md), 23 Nov 2026
