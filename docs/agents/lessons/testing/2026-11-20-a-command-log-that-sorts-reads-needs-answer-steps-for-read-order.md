# A command log that sorts reads needs answer steps for the read order that matters

- Lesson: A recorded command log that sorts each run of reads outside a transaction (to absorb `Promise.all`) also sorts reads the code makes one after another, so a mutant that swaps two sequential reads changes no command. For every order the code depends on, add a step whose answer changes when the order does. In `runApply` that is three steps: a retry whose preview has ended still replays (the request-id read comes before the preview read), a request refused for no preview ends no stale run, and a request id reused for another row ends none of its own stale run (refusals come before a stale run is ended).
- Why: #6405 Part 1, steps 100b, 104b and 112b of `admin-money-operations.recorded.mongo.spec.ts`. The first digest showed the three `runApply` reads as one sorted run in every apply recording, so no recording held their order until these steps were added.
- Source: #6405 Part 1
