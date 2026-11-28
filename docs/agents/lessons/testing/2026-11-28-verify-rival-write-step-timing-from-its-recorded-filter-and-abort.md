# Verify a rival-write step's timing from its recorded write filter and abortTransaction

- Lesson: Before trusting a rival-write race step, check its recording to confirm the write's filter carries the value the read saw (proving the rival landed after the read) and the refused write logs `abortTransaction` with only the rival's row changed.
- Why: Checking both in `#7105` steps 529 and 530 (filter `session_version: 3`, 404, no audit row) confirmed the rival ran between the read and the write rather than before the read.
- Source: #7105 (`notes/reviews/7105-ccc558d.md`)
