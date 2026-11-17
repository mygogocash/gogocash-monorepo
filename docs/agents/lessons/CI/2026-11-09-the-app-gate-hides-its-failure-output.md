# The app gate hides its failure output

- Lesson: The app stage discards stdout and stderr, so a red gate prints only `FAILED` and the coverage command name.
- Why: At load about 45 one push outran a 45-minute limit and the next failed after two hours, while the same command at load about 12 passed in 10 minutes (1335 files, 14633 tests), so give pushes the 2-hour limit, and treat a session restart as a cancel of background shell tasks.
- Source: #5978
