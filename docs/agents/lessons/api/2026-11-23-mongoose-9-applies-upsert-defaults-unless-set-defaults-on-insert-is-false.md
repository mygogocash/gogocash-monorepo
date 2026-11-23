# Mongoose 9 applies upsert defaults unless setDefaultsOnInsert is false

- Lesson: In Mongoose 9, upserts apply schema defaults unless `setDefaultsOnInsert` is `false`, so dropping `setDefaultsOnInsert: true` is wire-equivalent and can only be killed by a call-shape spec.
- Why: In #6933, mutant MY3 (dropping `setDefaultsOnInsert: true`) survived both the MongoDB contract and all 369 recorded steps.
- Source: #6933 (6933-d3e117a.md), 23 Nov 2026
