# Platform logs are capped by line count

- Lesson: Railway log retention is line-bounded at 1500 lines, about 9.6 hours on production and a 7-minute boot window on preview.
- Why: An empty log is not health.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
