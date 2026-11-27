# Kill a cron in-flight guard with an entry count

- Lesson: When the job and the cron both keep a drain-in-flight promise, prove the cron guard by counting how many times the job is entered, not by the job's outcome.
- Why: Removing the cron's `if (this.drainInFlight) return` still leaves the service guard, so the recorded job result stays the same. A second call while the first promise is pending enters the job only when the cron guard is gone.
- Source: #6915, 26 Nov 2026
