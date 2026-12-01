# When every heavy1 slot is held, run a two-spec mutant sweep directly on a private mongod

- Lesson: When every `heavy1` slot is held by other sessions' sweeps, run a targeted two-spec mutant sweep on a private mongod directly (heavy1's header says targeted runs of a few spec files are not heavy), cancel the queued waiter by its `heavy1` bash pid, and make the runner count skipped tests as INVALID, not as survivors.
- Why: In the #7130 review five slots were held, and 96 mutant runs took about 4 minutes direct; without `QA_LOCAL_MONGO_URI` the `describe.skip` specs would have read as survivors.
- Source: #7130 (`notes/reviews/7130-64dcaba-local-coverage.md`)
