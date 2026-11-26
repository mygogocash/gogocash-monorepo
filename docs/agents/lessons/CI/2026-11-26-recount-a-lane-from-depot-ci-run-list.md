# Recount a lane from depot ci run list

- Lesson: `depot ci run list -o json` gives each run's trigger, ref and status. That is enough to recount a month's runs per lane, without one `depot ci metrics` call per run.
- Why: #7029's review used the list output to recount a lane.
- Source: #7029 (`notes/reviews/7029-4f42b82.md`)
