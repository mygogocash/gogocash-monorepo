# When a contract test swaps explicit negative pins (doesNotMatch /pull_request

- Lesson: When a contract test swaps explicit negative pins (doesNotMatch /pull_request:/) for a parsed key set, run the OLD pins' mutants on the NEW test: a regex that reads keys only inside an indented block, without optional quotes, is blind to shapes the substring caught.
- Why: On #6724 a trigger after a column-0 comment inside on: was killed on the base and survives on the head.
- Source: #6724 ([6724-6caf8b0])
