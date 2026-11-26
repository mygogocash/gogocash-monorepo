# Read Python mutant-runner progress from its results JSON, not redirected logs

- Lesson: Read live progress of a Python mutant harness from the results JSON file it rewrites after each mutant rather than tailing a redirected log file.
- Why: A Python harness printing per-mutant lines to a redirected file is block-buffered, so its log lags behind actual progress.
- Source: #6982 (`notes/reviews/6982-0951659.md`)
