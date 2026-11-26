# Pin deferred thenables in Promise.all with per-entry build throws

- Lesson: When `Promise.all` on main holds deferred Mongoose `Query` or `Aggregate` thenables (no `.exec()`), move each read as a plain, non-`async` adapter method returning the model's `Query` or `Aggregate` directly with no `.then` wrapper, because even a bare `.then((rows) => rows)` changes the send order. Pin it in the port contract with a synchronous build-time throw test for every list entry (not just later ones, since a send-order test cannot see an `async` wrapper on the first entry) plus a send-order test.
- Why: On `#6916`, an `async` adapter read fired before its peers and hid a build-time throw, a bare `.then` wrapper changed `Promise.all` send order on step 52, and the send-order test alone could not catch making the first entry (`groupHopClassCounts`) `async`.
- Source: #6916 (`apps/api/src/involve/involve-tracking-liveness.port.contract.ts`)
