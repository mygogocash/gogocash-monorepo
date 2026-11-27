# Count Depot runs with a trigger filter

- Lesson: Count Depot runs with `depot ci workflow list --trigger <event>`. An unfiltered list stops at 200 rows and drops older runs of a busy workflow. Read each run's job total too.
- Why: #7023's review found an unfiltered list drop early November, and mongo-specs `depot ci run` trials run four shards the row count alone hides.
- Source: #7023 (`notes/reviews/7023-f5d514f.md`)
