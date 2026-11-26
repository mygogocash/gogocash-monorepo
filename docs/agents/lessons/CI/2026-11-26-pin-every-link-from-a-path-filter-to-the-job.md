# Pin every link from a path filter to the job

- Lesson: A fix that relies on a filter-to-job chain must pin every link: the path in both filter lists, the `changes` output, the job's `if`, and the gate's `needs`. Pinning the filter lists alone leaves the job free to ignore them.
- Why: #7016's re-check F2 pinned the `workflows` filter lists and not the job `if` that decides whether that job runs.
- Source: #7016 (`notes/reviews/7016-45cce28-recheck.md`)
