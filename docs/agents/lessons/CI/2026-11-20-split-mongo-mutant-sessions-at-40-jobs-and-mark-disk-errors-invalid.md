# Split Mongo mutant sessions near 40 jobs and treat out-of-space rows as INVALID

- Lesson: Split MongoDB mutant sessions around 40 jobs on one `mongod` 1 GiB RAM disk, grep the Jest output for `available disk space ... less than required minimum` (`mongod.log` may stay clean), and classify disk-flagged rows as `INVALID`, never kills.
- Why: On #6812, a long session filled the 1 GiB RAM disk after ~50 spec files, causing later jobs O6-O10 to fail every test.
- Source: #6812 (6812-ea2614e). See also [a-full-disk-fails-every-real-mongo-test](../testing/2026-11-13-a-full-disk-fails-every-real-mongo-test.md).
