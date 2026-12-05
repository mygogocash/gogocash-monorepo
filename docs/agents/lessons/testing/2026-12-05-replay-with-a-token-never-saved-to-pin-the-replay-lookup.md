# Replay with a token never saved to pin the replay lookup

- Lesson: When an idempotent apply first looks its request id up and replays, and only later starts the run (the unique key refusing a duplicate, then a re-read that replays too), test the first lookup with a retry that names a preview token never saved, or one that has expired. A plain retry, or a retry for another target, passes with the lookup broken: the duplicate start and the raced re-read give the same answer. Only the preview check, which runs between the lookup and the start, tells the two paths apart.
- Why: In #6405 Part 4a, the mutant that sent the replay lookup (`findRun`) another request id was not killed by "is refused for other IDs and ends nothing". It was killed only by the four cases whose retry carries a token never saved, which answered `PREVIEW_REQUIRED` instead of the stored answer, on the in-memory models and on MongoDB alike.
- Source: #6405 Part 4a
