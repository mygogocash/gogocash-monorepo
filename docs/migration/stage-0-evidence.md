# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.12 Making MongoDB read-only for the freeze (#6349)

Run on 14 Nov 2026 on a developer Mac, not on production: `node scripts/migration/mongo-readonly-drill.mjs`. The drill starts its own MongoDB 8.3.7 (the pinned, hash-checked build the tests use), one member, replica set `rs0`, with a keyfile and two users: root, and an application user with read and write on one database. Three runs gave the same result.

| Way | A write by the application user | A read | A full read of every collection | A transaction that was open | A write by root | The lift |
| --- | --- | --- | --- | --- | --- | --- |
| A. Role change: the application user becomes read only | refused (Unauthorized) | ok | ok | refused (Unauthorized) | ok | lifted in 0.0 s |
| B. Lock: `fsyncLock` on the member | left waiting | ok | ok | blocked the way until it ended (the drill aborted it) | left waiting | lifted in 0.0 s |
| C. Step-down: the member stops being primary | refused (NotWritablePrimary) | ok | ok | refused (NotWritablePrimary) | refused (NotWritablePrimary) | lifted in 0.1 s |

What each row means for the freeze:

- **A does not bind root.** A root connection still writes. The production services are believed to connect as root (#6348 prints the role names), so A alone protects nothing until each service has its own user.
- **B refuses nothing.** A write waits and holds its connection; the driver retries a transaction for up to 120 seconds. The lock command itself waited for the open transaction to end, so it cannot be put on while a transaction is running.
- **C binds every user, root included, and refuses at once.** A transaction that was open cannot commit. Reads worked only because the drill connected straight to the member and allowed reads from a member that is not primary (`directConnection=true`, `readPreference=secondaryPreferred`). The copy must connect the same way; the API's own reads, which ask for the primary, will fail while C is on.

**Recommendation: C, the step-down** (`replSetStepDown` with `force: true` as root; lifted with `replSetFreeze: 0`). The freeze runbook proves it with one refused write as root before the copy starts.

Not verified by this drill:

- Whether C survives a restart of the member. With one member, a restarted `mongod` can elect itself again. The runbook must stop Railway from restarting the service, or check the refused write again after any restart.
- How long C holds. The drill asked for 600 seconds and lifted it after a few. The runbook must ask for a period longer than the copy, or repeat the command.
- Production itself: the server version, the users and their roles, and the connection options the services use. Those come from the #6348 run.
