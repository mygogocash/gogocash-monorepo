# Depot rewrites a completed check run in place

- Lesson: Depot can rewrite a completed check run in place when a later run of the same job lands on the same commit. The check-run id stays; the summary can change to the later run. Read the summary's run id, not only the check-run id.
- Why: #7047 found a check run on a main commit that kept an earlier run id in the URL and carried a later lane run's summary.
- Source: #7047 (`notes/reviews/7047-4f6cdc7.md`)
