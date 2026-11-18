# Put Jest path arguments before any array flag (`--coverageReporters=none`)

- Lesson: Put Jest path arguments before any array flag (`--coverageReporters=none`), or the flag swallows them and the whole suite runs.
- Why: A 2-file race loop ran the full API suite for 6 minutes.
- Source: #6747 ([6747-906087d])
