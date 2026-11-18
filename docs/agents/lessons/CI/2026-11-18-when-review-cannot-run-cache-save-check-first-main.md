# When a review cannot run a cache save, check the first main run's log for "Cache saved with key

- Lesson: When a review cannot run a cache save, check the first main run's log for "Cache saved with key:" lines instead of its green status.
- Why: Actions/cache/save at 55cc834 logs a warning and exits 0 on a failed save, and #6775's writer dry run never ran a save.
- Source: #6775 ([6775-68ad42a])
