# Add contract cases when a port move places input validation inside the adapter

- Lesson: Whenever a move places input normalization or validation (such as `requireTrimmedString`) behind a port, add contract tests covering trimmed hits and rejected empty or over-length inputs.
- Why: On #6891, no recorded step or unit spec exercised the moved `requireTrimmedString` guard, so mutant R15 survived 361 + 123 tests.
- Source: #6891 (`notes/reviews/6891-da1c3c4.md`)
