# Keep a follow-up job out of the concurrency group of the job it follows

- Lesson: Do not put a job that `needs` another job into that job's `concurrency` group to make the pair atomic. Leave the follow-up job in no group, and cover the gap in the code that reads the shared state (in #6969, the runner holds back one review's cap for a verdict not yet posted).
- Why: The follow-up job starts waiting only when its predecessor ends, so a run that queued earlier takes the slot first, and the next job to queue cancels the one that waits. In #6969 that would have dropped a verdict comment, which is the spend ledger's only record of that review.
- Source: #6969 (notes/reviews/6969-b179639-delta.md, finding M1), 23 Nov 2026
