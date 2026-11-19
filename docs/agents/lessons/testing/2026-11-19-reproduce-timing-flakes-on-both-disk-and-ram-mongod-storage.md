# Name mongod storage beside timing-flake rates and reproduce on both disk and RAM

- Lesson: Always state the `mongod` storage mode beside any timing-flake rate, and test race or lease flakes under both `MONGO_TEST_STORAGE=disk` and default RAM disk (noting `startReplicaSet` without `dbPath` uses disk).
- Why: Main lost-renewal test failed 3/50 on disk-backed `startReplicaSet` (about 13 to 19 ms swap) in `#6807` while passing 0/60 on RAM disk (~2 ms swap).
- Source: #6807 (6807-645b496)
