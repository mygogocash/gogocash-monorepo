# @gogocash/api-contract-golden

The golden HTTP harness for the Workers port of the API (migration Route A, W1 S2). It records what the real Nest app answers and replays those answers against a Worker. The Nest app is booted from this checkout's `apps/api` against a local mongod 8.0.28 replica set, with a frozen clock. The Worker's PGlite holds the same documents, written the way the sync bridge writes them. A port is right for a recorded request only when the Worker sends back the same status, the same headers (transport headers aside) and the same body bytes.

The package is test tooling. Nothing deployed imports it.

## Fixtures

A suite is a TypeScript module next to the spec that replays it. Its default export is a `GoldenSuite` (`src/fixture.ts`) with these parts:

- the op it proves;
- optional Nest flags;
- scenarios. Each scenario has a clock (`now`), the documents of each collection as canonical EJSON, and the requests to send.

Recording a suite writes a `<name>.golden.json` fixture (schema `gogocash.golden-http.v1`). It holds each request as sent and Nest's answer: the status, every header except the transport ones (`date`, `connection`, `keep-alive`, `transfer-encoding`; `src/headers.ts`), and the body. The body is stored as UTF-8 text, or as base64 when its bytes are not valid UTF-8.

A fixture never holds a credential:

- An admin request carries an `auth` spec (`GoldenAdminAuth`). The recorder and the replay mint the same token from it (`src/tokens.ts`), using the fixed public test secrets.
- `parseGoldenFixture` refuses a fixture that stores a Bearer token.
- Documents are synthetic. Use `example.test` addresses and placeholder values only.

Never edit a fixture by hand. Re-record it. `assertRecordedFrom` fails a replay whose fixture no longer matches its suite.

## Recording

You need a mongod 8.0.28 binary. That is the E2E compose pin. Point `GOLDEN_MONGOD_BINARY` at the binary, or keep the one mongodb-memory-server caches in `~/.cache/mongodb-binaries`. Nothing is downloaded. Recording also needs `apps/api`'s own dependencies, which the shared `node_modules` already provide. CI copies the binary out of the digest-pinned E2E image (`.depot/workflows/api-golden.yml`).

```bash
node packages/api-contract-golden/bin/record.ts --suite apps/customer-api/test/golden/countries.suite.ts --out apps/customer-api/test/golden/countries.golden.json
node packages/api-contract-golden/bin/record.ts --suite apps/customer-api/test/golden/countries.suite.ts --out apps/customer-api/test/golden/countries.golden.json --check
```

A recording takes 10–15 s per suite on the founder's Mac (all 19 in about 4 min, 2026-10-14); allow more on a CI runner. Run a long one in the background and read its output file:

1. Start the replica set, then start the API on it (`src/record/mongod.ts`, `src/record/nest.ts`).
2. Wait for `/health/ready`. Then wait until the boot seeders stop writing: the database's `dbHash` must stay unchanged for one second.
3. Record each scenario twice (`src/record/recorder.ts`).

`--check` records the suite again and compares the result with the committed fixture. Exit codes:

- **0**: the fixture matches a fresh recording.
- **1**: DRIFT. Each difference prints as a `golden: drift:` line, naming the scenario, the exchange and what differs, followed by the fixture's path.
- **2**: a usage error, or a committed fixture that is missing or is not a golden fixture. Nothing is recorded.
- **3**: the recording itself failed, for example because no mongod 8.0.28 was found. An error that escapes the recording (an uncaught exception or an unhandled rejection) is also 3, never 1.

Review the diff of every re-recorded fixture: the diff is Nest's behaviour changing.

`api-golden.yml` runs `record.ts --all --check` on W1-direct changes; ci.yml runs the replays. On DRIFT, re-record, review the diff and port the change to the Worker in the same PR (§5).

### Checking every suite

`record.ts --all --check` re-records every committed suite (`apps/*/test/golden/*.suite.ts`) in check mode, one after another. It prints one `golden-check: PASS|DRIFT|ERROR` line per fixture. `--summary <file>` appends a Markdown table to that file, which is how CI fills its step summary. `--all --list` prints each suite and its fixture, tab-separated, and records nothing.

Each check runs this script with `--check` as its last argument, and only `PATH`, `HOME` and `GOLDEN_MONGOD_BINARY` are passed on. A check never writes a fixture. If the fixture's bytes change during a check, the result is `ERROR (the check wrote the fixture)`, whatever its exit status.

Exit codes: **0** when every fixture matches; **1** when any fixture drifts, even if another check could not run; **2** when the suites and fixtures cannot be listed or do not pair up; **3** when the mongod preflight fails, or when a check errors and no fixture drifts.

Each suite has 5 minutes. A suite that runs longer is killed and reported as `ERROR (signal SIGKILL)`. A killed suite may leave its loopback mongod and API process running, holding only a loopback port and a temporary dbpath, until the machine or runner ends. Stop them by hand when that happens.

## Determinism

Recording the same suite twice gives the same bytes:

- **One clock.** `src/record/nest-clock.cjs` is preloaded into the API process. It freezes `Date` at the scenario's `now` and moves the clock per scenario over IPC. The replacement is still named `Date`, because Mongoose resolves schema types by name. The replay passes the same instant to the Worker's `createApp({ now })`.
- **A fixed environment.** The API's environment is built from scratch. It never inherits the developer's shell, so shell secrets never reach the API. It holds:
  - the public test secrets;
  - the local replica set;
  - `TZ=UTC`;
  - `NODE_ENV` unset (the E2E stack's mode);
  - the suite's flags.

  A suite may not set a name that looks like a credential or an address.
- **Loopback only.** Every server the API starts listens on 127.0.0.1, and so does mongod.
- **Exact documents.** Before each scenario, every collection is emptied and the scenario's documents are inserted from canonical EJSON, so an Int32 stays an Int32. The recorder then checks that Mongo stored exactly the bytes the replay will load (`documentBytes`).
- **No writes.** A request that changes any of the scenario's collections, or `useradmins`, `admin_roles` or `admin_regions`, fails the recording. A read that writes cannot be replayed.
- **Two identical runs.** Each scenario is recorded twice, and the two runs must be byte-identical.

## Replay

A replay spec does the following, as `apps/customer-api/test/golden.spec.ts` does:

1. Parse the fixture and call `assertRecordedFrom(fixture, suite)`.
2. Per scenario, apply the D1 draft to a fresh PGlite and call `loadScenario`. It writes each document through `packages/data-model` `toPg` and the sync bridge's binder into the schema `packages/db/ddl/domains.json` gives the collection.
3. Send each request with `goldenRequest`.
4. Compare `goldenResponse(response)` with the recorded answer using `diffResponse`. An empty list means the same bytes.

Workspaces import this package by relative path (`../../../packages/api-contract-golden/src/index.ts`), as they import the kernel.
