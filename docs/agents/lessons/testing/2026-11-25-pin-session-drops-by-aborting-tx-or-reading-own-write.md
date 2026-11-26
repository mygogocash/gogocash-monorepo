# Make a dropped session change an answer by aborting or reading an own write

- Lesson: Do not rely on `inSession` in the command log to pin a session: make a session drop change an answer by aborting the transaction (rows must not change) or by reading a row the transaction itself wrote first.
- Why: A transaction tag on the command log is only a command pin (`#6895` `A21` and `C01`–`C06` died only on `inSession`, with `A21` caught by no other spec).
- Source: #6895 (`notes/reviews/6895-e734da2.md`)
