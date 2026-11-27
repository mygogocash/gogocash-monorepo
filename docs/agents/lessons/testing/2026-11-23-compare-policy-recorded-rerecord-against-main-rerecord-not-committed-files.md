# Compare policy.recorded.mongo.spec.ts re-records against a fresh re-record on main

- Lesson: Compare a re-record of `policy.recorded.mongo.spec.ts` against a fresh re-record on `main` rather than raw `diff -r` against committed files, because aggregate `policy_category_sources` rows flip `source`/`source_key` key order from run to run.
- Why: In the #6949 review, steps 25 and 29 replayed cleanly under `toStrictEqual` while `diff -r` against committed files reported key-order noise on both `main` and head.
- Source: #6949 (6949-c684e3a.md), 23 Nov 2026
