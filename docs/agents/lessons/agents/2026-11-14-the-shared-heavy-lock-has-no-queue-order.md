# The shared heavy lock has no queue order

- Lesson: The shared heavy-job lock is a mkdir spin with a 5 second poll and no queue order, so whoever polls first after a release wins, and each step should be wrapped in a timeout.
- Why: Four other jobs held the slot for about 12 minutes so a queued check never ran, and on #6333 three queued jobs sat 30 minutes behind a 40-minute push gate while a job that ran typecheck, lint:ci, and knip first and skipped suites on failure won after 240 seconds and finished in 17 minutes.
- Source: #4157
