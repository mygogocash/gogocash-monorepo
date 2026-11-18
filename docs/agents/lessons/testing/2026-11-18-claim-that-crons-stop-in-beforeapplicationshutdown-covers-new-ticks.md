# A claim that "the crons stop" in `beforeApplicationShutdown` covers new ticks only

- Lesson: A claim that "the crons stop" in `beforeApplicationShutdown` covers new ticks only: cron 4.4.0 `stop()` does not wait for a running tick unless `waitForCompletion` is set.
- Why: #6747's "a worker cron cannot reach an ended pool" (I4).
- Source: #6747 ([6747-906087d-r2])
