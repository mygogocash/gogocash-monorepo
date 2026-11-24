# Split full-spec recorded mutant sessions around 13 jobs on the 1 GB RAM disk

- Lesson: Full-spec recorded mutant jobs consume roughly 20 MB each on the 1 GB RAM disk, so split sessions around 13 jobs or pass `MONGO_TEST_STORAGE=disk` rather than running large batches on one RAM-disk `mongod`.
- Why: In #6905, 27 mutant jobs failed on `MongoServerError 14031 available disk space` in step 33 and looked like mutant kills until the logs were read.
- Source: #6905 (6905-9ed5ad0.md), 23 Nov 2026
