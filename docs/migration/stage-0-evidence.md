# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.12 Making MongoDB read-only for the freeze (#6349)

Run on 14 Nov 2026 on a developer Mac, not on production: `node scripts/migration/mongo-readonly-drill.mjs`. The drill starts its own MongoDB 8.3.7 (the pinned, hash-checked build the tests use), one member, replica set `rs0`, with a keyfile and two users: root, and an application user with read and write on one database. The table is the output of one run; a second run differed only in the number of milliseconds in row B.

| Way | A write by the application user | A read | A full read of every collection | A transaction that was open | A write by root | The lift |
| --- | --- | --- | --- | --- | --- | --- |
| A. Role change: the application user becomes read only | refused (Unauthorized) | ok | ok | next write: refused (Unauthorized); commit: ok | ok | lifted in 0.0 s |
| B. Lock: `fsyncLock` on the member | left waiting | ok | ok | the way did not go on in 3 s while it was open; it went on 96 ms after the drill aborted it | left waiting | lifted in 0.0 s |
| C. Step-down: the member stops being primary | refused (NotWritablePrimary) | ok | ok | next write: refused (NotWritablePrimary, marked for a retry); commit: refused (NotWritablePrimary) | refused (NotWritablePrimary) | lifted in 0.1 s |

"Refused" means the server answered with one of a fixed list of refusal codes. A dropped connection or any other failure is printed as "error" and disqualifies the way.

What each row means for the freeze:

- **A does not bind root, and lets an open transaction finish.** A root connection still writes. The production services are believed to connect as root (#6348 prints the role names), so A alone protects nothing until each service has its own user. The transaction that was open could not write again, but it committed what it had already written.
- **B refuses nothing.** A write waits, holds its connection and gets no answer. The lock command did not go on within 3 seconds while a transaction was open, and went on about 0.1 seconds after the drill aborted that transaction. The drill did not wait to see whether the lock would have gone on by itself later.
- **C binds every user, root included, and refuses at once.** A transaction that was open could neither write again nor commit. Reads worked on the drill's connection, which goes straight to the member and allows reads from a member that is not primary (`directConnection=true`, `readPreference=secondaryPreferred`). The copy must connect the same way.
- **The next write inside a transaction under C is refused with a mark for a retry.** The API runs transactions through the driver's `withTransaction` (for example `apps/api/src/admin/admin.service.ts:1289`), and driver 7.8.0 keeps retrying such an error for up to 120 seconds (`node_modules/mongodb/lib/sessions.js:466`). So a caller in a transaction may wait up to two minutes for its error, not get it at once. The drill did not time this. It is one more reason for the runbook to stop the writers before C goes on.

**Recommendation: C, the step-down** (`replSetStepDown` with `force: true` as root; lifted with `replSetFreeze: 0`; both as the drill ran them). The freeze runbook proves it with one refused write as root before the copy starts.

Not verified by this drill:

- Whether C survives a restart of the member. With one member, a restarted `mongod` may elect itself again. The runbook must stop Railway from restarting the service, or check the refused write again after any restart.
- How long C holds. The drill asked for 600 seconds and lifted it after a few. The runbook must ask for a period longer than the copy, or repeat the command.
- What the API's own reads do while C is on. The drill never connected with the API's connection options.
- Production itself: the server version, the users and their roles, and the connection options the services use. Those come from the #6348 run.
