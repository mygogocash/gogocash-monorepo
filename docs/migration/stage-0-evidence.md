# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Run once per service on 14 Nov 2026, 16:24 to 16:26 UTC (23:24 to 23:26 Bangkok
time), by the Mac Studio session on Fronk's go ("Go for both (Recommended)"; record:
#6306 comment 6880124060 and #6339). The probe was
`scripts/migration/neon-tcp-probe.mjs` exactly as on main at `ccde095e72c`
(SHA-256 `a8794f4acd67ccc7218f404021ef01e598ddabae97bf4ed83823a698d5064204`), sent into each
container through `railway ssh`, run with Node, and deleted after the run (each
run printed `removed`). It opens TCP connections only: no login, no query, no
credential.

Targets: the pooled and the direct host of the `preview` branch of the Neon
project (AWS `ap-southeast-1`), port 5432; the host names are on #6339. Each target: 300 connections 50 ms apart, the first
20 not counted, so 280 samples. A TCP connect is one round trip, so p50 is the
network round trip.

| Container (Railway service, environment) | Host   | Samples | Failures | p50 ms | p95 ms | Max ms |
| ---------------------------------------- | ------ | ------: | -------: | -----: | -----: | -----: |
| `gogocash-api-preview`, preview          | pooled |     280 |        0 |  3.499 |  4.199 | 12.098 |
| `gogocash-api-preview`, preview          | direct |     280 |        0 |  3.562 |  4.393 | 39.641 |
| `gogocash-api`, production               | pooled |     280 |        0 |  3.662 |  4.309 |  4.837 |
| `gogocash-api`, production               | direct |     280 |        0 |  3.646 |  4.185 |  7.564 |
| `gogocash-worker`, production            | pooled |     280 |        0 |  3.673 |  4.359 |  4.669 |
| `gogocash-worker`, production            | direct |     280 |        0 |  3.697 |  4.283 |  4.609 |

Both names resolved to IPv4. Port 5432 is open from inside the Railway
containers with no further setting (a "Not verified" item of the Plan).

Railway region (S0.1): not recorded in this file yet. S0.1 is Fronk's step; the
numbers above stand without it, because they are measured from where the
containers run.

**Verdict: no region move (D7).** The p50 is 3.5 to 3.7 ms from every container,
under the Plan's 5 ms line, and the p95 is under 4.4 ms. One connect is one
round trip, so a query on an open pooled connection pays about 3.7 ms of network
per round trip from production.

## S0.9 Transaction inventory (#6347)

- **What:** every place the API opens a database transaction, read from the
  syntax tree of the production files under `apps/api/src`.
- **When:** 15 Nov 2026, at main `e2fde192f`.
- **Repeat:** `npm run audit:transaction-inventory -w gogocash-api`. It rewrites
  [`tx-sites.json`](./tx-sites.json) and [`tx-sites.md`](./tx-sites.md). The
  spec `apps/api/src/audit/transaction-inventory.spec.ts` fails when either
  file is stale.
- **Result:**

  | Kind            | Count | Definition                                                                                                                               |
  | --------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
  | Opening sites   | 54    | A call that opens a transaction itself, outside a wrapper                                                                                |
  | Wrapper sites   | 40    | A call inside one of the 36 wrappers: functions that run their callers' work in a transaction                                            |
  | Wrapper callers | 93    | A call to a wrapper from outside a wrapper                                                                                               |
  | Total sites     | 187   |                                                                                                                                          |
  | Unresolved      | 41    | No model and no raw collection is visible in the transaction's work, nor one step on in the same file; each names where the session goes |

- **How it compares with the first count:** a text search found 72
  `withTransaction(` calls in 45 files. The scan finds the same 72, plus two
  `store.transaction(` calls and one `runInTransaction(` call that the search
  missed: 75 opening calls, 54 outside a wrapper and 21 inside one. The 93
  wrapper callers were in no earlier count; 35 of them call
  `withIntegrityMutation` from nine files.
- **What a cross-review changed (14 Nov 2026):** the first version of the scan
  found 23 wrappers and 78 callers. It missed wrappers that take their
  callers' work as a hook on an input object (`input.beforeWrite(session)`),
  as an arrow on an object property, or as an arrow a method returns. A second
  review found one more: a hook forwarded as a member of a new object
  (`{ afterApply: release.afterApply }`), used when an admin releases a
  quarantined conversion. Those are now found, with their callers, four of
  which are money paths: paying a
  reward row, settling a scheduled reward, an admin wallet adjustment, and
  granting a reward record on withdrawal.
- **What the second cross-review changed (15 Nov 2026):** the column that
  says where the session goes listed plain data (`id`, `quest`, `payload`),
  took every parameter of a callback as the session, and did not read work
  that was not written inline. It now lists real destinations only: a call
  that is given the session, a function passed as the work, `name (work passed
in)` for work the enclosing function received, and `callee (no session)` for
  a call made by work that never uses the session. It reads both arms of a
  conditional hook, a hook given by name on an object, and work handed to a
  fence called at once (`fence(a, b)(work)`) or kept in a variable. The admin
  wallet adjustment now shows six models, and the unresolved count went from
  44 to 41. A returned fence called with inline work is one row, not two. A
  parameter that is a store (named or typed as a model or a repository) is no
  longer taken as a hook.
- **Limits:**
  - The scan follows a session one step, into a method or function of the
    same file. It does not follow it into another file, so the 41 unresolved
    sites name the callee and not its collections.
  - A wrapper is found by its shape, not from a hand-kept list. The hook rule
    (a member of a parameter called with the session) also matches a function
    that is given a port object and calls it with the session; one function,
    `applyBrandLinkageRollout`, is listed as a wrapper for that reason. A
    function that only passes such an object on becomes a wrapper too. A
    parameter named `...Model`, `...Repository` or `...Repo`, or typed
    `Model<...>`, `Collection<...>` or `...Repository`, is left out; a store
    passed under another name and type is not.
  - A wrapper that only passes a hook object on is a wrapper even when none
    of its present callers gives it a hook (`storeConversion`,
    `upsertWithAttributionReceipt`). A caller that passes no work of its own
    is still listed, with `(the wrapper's own work)` as where the session goes.
  - A store is recognised by a name ending in `Model`, or by a database
    method called on a member of `this`. A store reached another way (a field
    named `model` on another object) is not seen, and its site stays
    unresolved.
  - Not found: a wrapper imported as a default import under another name. No
    production file does this today.
  - A fence that is stored in a variable and called later is listed where it
    is made, or where work is handed to it (`(session work)`), not at every
    later call.
  - A public wrapper called on another object is matched through the type
    written for that object in the same file, or by the work passed in taking
    a `session`.
  - Sites carry no line number, so an edit that only moves code does not make
    the list stale. A site inside an arrow on an object property is named by
    the method around it, then the property (`BrandPagesService.writeInfo > enforced`).
  - Scope: production files under `apps/api/src`. The operator scripts in
    `apps/api/scripts` that open a transaction themselves, or implement a
    port's `withTransaction`, are not in this list; #6361 lists the scripts.
  - A hook is recognised when it is called with an argument named `session`,
    which is what every production use does. A hook forwarded through a local
    variable (`const hooks = input; inner(hooks)`) is not followed. In both
    cases the function is still listed as a site; what would be lost is its
    own callers. No production file does either today.

## S0.21 Scripts that talk to MongoDB (#6361)

Scanned on 14 Nov 2026 (main as merged into this branch that day): `npm run audit:script-inventory -w gogocash-api`. The list is [script-inventory.md](script-inventory.md) (every row in `script-inventory.json`).

- **178 scripts reach MongoDB:** 152 in `apps/api/scripts` and 26 at the repo root (176 and 24 when this list was first made; the read-only drill of S0.12 and its test are the two added). The first count, by text search, was 147 and 33.
- **Proposed:** keep and port 169, retire 6, ask 3. The drill and its test are kept by the rule (a document names the drill), but they are not ported: the drill exists for the freeze and ends with the switch. Nothing is deleted by this list; the retire and ask rows are Fronk's call.
- **Of the 169 kept, 125 can write and 44 are read only.** A script is marked as writing for any of four reasons: it, or code it loads, calls a database write method; it boots the API (it can then call any service); it sends a write to an HTTP API itself; or it runs a listed script that writes. The mark errs towards "writes"; "read only" is the scan's reading, not a proof.
- **Size of the port: 38 to 72 Parts** (37 to 71 without the drill), assuming one Part ports 5 to 8 read-only scripts or 2 to 4 that write. The first estimate for Stages 1 to 5 left the scripts out.
- **How the list stays true:** an API spec compares the listed files and their "writes" mark with a fresh scan, and fails when a script proposed for retirement gains a caller. The same check runs from the repo's delivery tests (`scripts/migration/script-inventory-drift.test.mjs`), so a pull request that only adds a root script is checked too. The callers, which come from documents and skills, are not compared byte for byte: a document edit must not turn the API tests red.
- **What two reviews changed:** two reconcile scripts that write conversions and the quest outbox were marked read only, and so was an operator script that clears reservations through the admin API; all are now marked as writing, as is a wrapper that runs a writing script. Imports are read from the syntax tree, so a dynamic import, a side-effect import and the API alias `src/` are followed. A wrapper of any kind that runs a listed script, by file name or by its package script, is listed.
- **Limits:**
  - The scan reads the script, the scripts it loads to any depth, and one step into the API source. A write several steps into the API is seen only when the script boots the API.
  - A script that builds a module name at run time, or runs another script through a variable, is not followed.
  - A write through an HTTP API is seen when the script names the method itself. A script that calls a helper of another file to send it is not marked for that reason.
  - "Read only" means the script does not write MongoDB and sends no write to an API. It does not mean the script writes nothing: the backup script deletes old archives from object storage, and several scripts write local files.
  - Three scripts that only set up or drop a local test database (`e2e-run-tests.sh`, `e2e-init-mongo-rs.sh`, `mongo-test-replset.mjs`) are marked read only: they are not meant to touch a shared database, though their host can be overridden.
  - A write sent with a method held in a variable (`fetch(url, { method })`), or by `curl -d` with no method named, is not marked. No listed script does either today.
  - A verdict of keep-and-port means something in the repo names the script, not that it is still used.

## S0.12 Making MongoDB read-only for the freeze (#6349)

Run on 15 Nov 2026 on a developer Mac, not on production: `node scripts/migration/mongo-readonly-drill.mjs`. The drill starts its own MongoDB 8.3.7 (the pinned, hash-checked build the tests use), one member, replica set `rs0`, with a keyfile and two users: root, and an application user with read and write on one database. The tables are the output of one run; a second run differed only in the number of milliseconds in row B.

**Table 1, straight to the member** (`directConnection=true`, `readPreference=secondaryPreferred`: how the copy will connect):

| Way                                                    | A write by the application user | A read | A full read of every collection | A transaction that was open                                                                        | A write by root              | The lift        |
| ------------------------------------------------------ | ------------------------------- | ------ | ------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------- | --------------- |
| A. Role change: the application user becomes read only | refused (Unauthorized)          | ok     | ok                              | next write: refused (Unauthorized); commit: ok                                                     | ok                           | lifted in 0.0 s |
| B. Lock: `fsyncLock` on the member                     | left waiting                    | ok     | ok                              | the way did not go on in 3 s while it was open; it went on 147 ms after the drill aborted it       | left waiting                 | lifted in 0.0 s |
| C. Step-down: the member stops being primary           | refused (NotWritablePrimary)    | ok     | ok                              | next write: refused (NotWritablePrimary, marked for a retry); commit: refused (NotWritablePrimary) | refused (NotWritablePrimary) | lifted in 0.1 s |

**Table 2, as the API connects** (`replicaSet=rs0` and the driver's defaults, which is what `docs/railway-mongo-replica-set.md` requires and `apps/api/src/app.module.ts` passes; the connection was open and used before the way went on). The last column is the same connection with one option added:

| Way                                                    | A write, connected as the API connects         | A read, connected as the API connects          | A read there with `readPreference=secondaryPreferred` added |
| ------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| A. Role change: the application user becomes read only | refused (Unauthorized) after 0.0 s             | ok after 0.0 s                                 | ok after 0.0 s                                              |
| B. Lock: `fsyncLock` on the member                     | left waiting after 40.0 s                      | ok after 0.0 s                                 | ok after 0.0 s                                              |
| C. Step-down: the member stops being primary           | error (MongoServerSelectionError) after 30.0 s | error (MongoServerSelectionError) after 30.0 s | ok after 0.0 s                                              |

The first version of this section had Table 1 only and said a write under C is refused at once. A cross-review measured the API's kind of connection and found otherwise; Table 2 is that measurement, repeated by the drill.

"Refused" means the server answered with one of a fixed list of refusal codes. A dropped connection or any other failure is printed as "error" and disqualifies the way.

What each row means for the freeze:

- **A does not bind root, and lets an open transaction finish.** A root connection still writes. The production services are believed to connect as root (#6348 prints the role names), so A alone protects nothing until each service has its own user. The transaction that was open could not write again, but it committed what it had already written.
- **B refuses nothing.** A write waits, holds its connection and gets no answer. The lock command did not go on within 3 seconds while a transaction was open, and went on about 0.1 seconds after the drill aborted that transaction. The drill did not wait to see whether the lock would have gone on by itself later.
- **C binds every user, root included. How it answers depends on the connection.** Straight to the member, a write is refused at once, and a transaction that was open could neither write again nor commit. On the API's kind of connection nothing is refused: the driver looks for a primary for 30 seconds (its default `serverSelectionTimeoutMS`) and then fails with `MongoServerSelectionError`, for a write and for a read alike. So while C is on, every API request that touches the database holds its caller for 30 seconds and then fails, reads included.
- **Reads under C work only where the connection allows a member that is not primary.** Table 1's connection does (the copy must connect that way), and so does the API's connection once `readPreference=secondaryPreferred` is added to it (Table 2, last column). Without that option the API cannot read.
- **The next write inside a transaction under C is refused with a mark for a retry.** The API runs transactions through the driver's `withTransaction` (for example `apps/api/src/admin/admin.service.ts:1289`), and driver 7.8.0 keeps retrying such an error for up to 120 seconds (`node_modules/mongodb/lib/sessions.js:466`). So a caller in a transaction may wait up to two minutes for its error, not get it at once. The drill did not time this. It is one more reason for the runbook to stop the writers before C goes on.

**Recommendation: C, the step-down, with a condition.** It is the only way that binds root and stops an open transaction from committing. Put on with `replSetStepDown` (`force: true`, as root) and lifted with `replSetFreeze: 0`, both as the drill ran them. The freeze runbook proves it with one refused write as root, on a direct connection, before the copy starts.

The condition: C alone breaks the API's reads, and the maintenance message approved on #6406 says "You can still browse". One of these has to hold before the freeze, and the choice is Fronk's (it is on the #6306 list):

|     | What                                                                                                                                             | Cost                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | The API reads from a member that is not primary during the freeze: `readPreference=secondaryPreferred` on its `MONGO_URI`, set before the freeze | A production variable change and a restart of the API and the worker, each on his go; measured here on one member, not on production |
| 2   | Members cannot browse during the freeze, and the message says so                                                                                 | New wording on #6406, in three languages                                                                                             |
| 3   | Way A instead of C, after every service has its own user that is not root                                                                        | The users must exist first (#6348 shows today's); an open transaction can still commit under A                                       |

How each way is lifted, as the drill ran it: A with `updateUser` giving the application user `readWrite` back; B with `fsyncUnlock`; C with `replSetFreeze: 0`, after which the member elects itself. Each lift is counted as done when the application user's next write succeeds.

Not verified by this drill:

- Whether C survives a restart of the member. With one member, a restarted `mongod` may elect itself again. The runbook must stop Railway from restarting the service, or check the refused write again after any restart.
- How long C holds. The drill asked for 600 seconds and lifted it after a few. The runbook must ask for a period longer than the copy, or repeat the command.
- The API itself. Table 2 uses the driver with the API's connection options, not the API: Mongoose buffering, the API's own timeouts and its error mapping were not exercised.
- Option 1 on production. `secondaryPreferred` was measured against one local member; whether every read path of the API accepts it (a read inside a transaction does not) is not checked.
- Production itself: the server version, the users and their roles, and the connection options the services use. Those come from the #6348 run.
