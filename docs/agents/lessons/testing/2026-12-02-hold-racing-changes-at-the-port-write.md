# Hold racing changes at the port write so both transactions are open

- Lesson: To test a race on real MongoDB, wrap the adapter with `Object.create(adapter)` and override the write methods to wait on a two-party barrier before they call the real method. Both changes then pass their checks and both transactions are open when they write. Run the spec several times, because either change can win. Assert what holds for every winner: the final rows, the error type of the losing change, and one activity row for each committed change. Build the expected list in the order of the read's sort, not in the commit order.
- Why: With `Promise.all` alone, the reads of one change could finish after the other change commits, so the race the test names might never happen. The first version of the edit-and-delete test failed once in three runs: it listed the activity rows in commit order, but the read sorted them by action.
- Source: #6402 Part 18 (admin-role.service.concurrency.mongo.spec.ts)
