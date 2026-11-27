# Pin contract writes by caller split and range decoys

- Lesson: When a partial unique index allows one in-flight row per kind, give a range predicate (such as `started_at: { $lt }`) its fresh decoy in a phase whose filter omits `kind` using a fresh row of another kind stored before the stale target; for multi-object writes, build each argument using the production caller's own split of fields, assert every field of each object on the stored row, and seed overwritten timestamp fields (`progressed_at`) to a value different from `now`.
- Why: On `#6916`, `reapStaleRuns`'s second phase had no fresh running decoy so dropping `started_at` survived both legs, both paused-hop hide tests put `partner_availability` in `partnerHidden` instead of `hideSet` so dropping `hideSet` passed the contract, and `claimNextQueuedRun` seeded `progressed_at: NOW` so dropping `progressed_at` from `$set` passed.
- Source: #6916 (`apps/api/src/involve/involve-tracking-liveness.port.contract.ts`)
