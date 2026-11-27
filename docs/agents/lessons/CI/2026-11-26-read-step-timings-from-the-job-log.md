# Read step timings from the job log

- Lesson: `depot ci metrics --job <id>` reports job-level time, CPU and memory only. To check a step's time, export the log with `depot ci logs <job-id> -o json`.
- Why: #7040's delta re-check needed setup time and the metrics command had no step timings.
- Source: #7040 (`notes/reviews/7040-b025f10-delta.md`)
