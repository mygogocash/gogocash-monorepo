# Find which API CI shard runs a spec using npx jest --listTests --shard

- Lesson: From `apps/api`, run `npx jest --listTests --shard=<k>/3` to confirm which CI shard executes a given spec.
- Why: Needed on #6891 to confirm the `gototrack` module spec ran in shard 3/3.
- Source: #6891 (`notes/reviews/6891-da1c3c4.md`)
