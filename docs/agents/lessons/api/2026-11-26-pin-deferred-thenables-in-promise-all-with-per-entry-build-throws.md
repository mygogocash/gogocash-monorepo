# Pin deferred thenables in Promise.all with per-entry build throws

- Lesson: A send-order test on `Promise.all` cannot detect an `async` wrapper on the first entry (because the first entry still starts first), so give every entry in the list its own synchronous build-time throw test alongside the send-order check; see [return-the-models-own-query-to-keep-a-list-read-lazy](2026-11-20-return-the-models-own-query-to-keep-a-list-read-lazy.md) for the underlying deferred-query pattern.
- Why: On `#6916`, making the first `summaryCounts()` entry (`groupHopClassCounts`) `async` still matched the `Promise.all` command-order check and was caught only by its own synchronous aggregate-throw test.
- Source: #6916 (`apps/api/src/involve/involve-tracking-liveness.port.contract.ts`)
