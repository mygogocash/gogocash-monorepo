# A default depot job token can create a check run

- Lesson: Depot CI's default job token (no `permissions` line in the workflow or the job) can create check runs (201). A declared block without `checks` is refused (403).
- Why: #7057 created a check run from the default job token and was refused when the block omitted `checks`.
- Source: #7057 (`notes/lessons-inbox.md`)
