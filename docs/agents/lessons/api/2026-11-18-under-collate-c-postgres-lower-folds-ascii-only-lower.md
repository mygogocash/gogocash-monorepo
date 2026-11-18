# Under COLLATE "C"

- Lesson: Under COLLATE "C", Postgres lower() folds ASCII only (lower('ĐƯỢC') is 'ĐƯỢc'), while a strength-2 MongoDB collation folds Vietnamese case too: a lower() key matches it only where the API restricts the values to ASCII.
- Why: #6748 probes on PostgreSQL 18.7 and MongoDB 8.3.7.
- Source: #6748 ([6748-6a1aa58])
