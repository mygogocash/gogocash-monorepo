---
name: gogocash-api-testing
description: >
  Run the apps/api Jest test suite correctly. Use whenever running, debugging, or
  reporting on apps/api tests — especially if suites "fail locally but pass in
  CI", or a CLI-guard / dotenv spec behaves differently on your machine than in
  CI, or a real-Mongo spec (*.mongo.spec.ts, *.mongo.integration.spec.ts, or
  an apps/api/test/*.e2e-spec.ts) reports "skipped".
---

# Run the apps/api tests the canonical way

Two invocation facts decide whether a local run matches CI. Get either wrong and
you get phantom failures that have nothing to do with the code.

## Always use `npm test`, never bare `npx jest`

```bash
cd apps/api
npm test                 # the only canonical invocation
```

The `test` script is:

```
NODE_OPTIONS="$NODE_OPTIONS --experimental-vm-modules" jest --maxWorkers=2 --workerIdleMemoryLimit=1GB
```

That `--experimental-vm-modules` flag is **required** — the suite runs ESM under
Jest's VM modules. A bare `npx jest <path>` omits it and roughly nine suites fail
for reasons unrelated to the code. Every "local baseline failure" ever reported
here traced back to a bare-`jest` invocation. If you must call jest directly,
`export NODE_OPTIONS="--experimental-vm-modules"` first. **cwd must be `apps/api`**
either way.

## The `.env` is neutralized for tests (since #1901)

`apps/api/package.json` sets
`jest.setupFiles: ["<rootDir>/test-support/neutralize-dotenv.ts"]`, which points
`DOTENV_CONFIG_PATH` at a nonexistent path. That makes `dotenv` a no-op for the
test process **and every spawned child**, so CLI-guard specs — which delete an env
var and assert the spawned CLI aborts — see no `.env`, exactly like CI. Without
it, a populated `apps/api/.env` re-supplied the deleted vars through the scripts'
`import 'dotenv/config'` and the guards never fired.

- Don't remove `dotenv` from the scripts to "fix" a guard spec — operators rely on
  it at runtime; the neutralization is jest-only.
- A contract spec (`neutralize-dotenv.spec.ts`) locks this wiring. If it fails,
  the setupFile entry or the `DOTENV_CONFIG_PATH` target has changed.

Verified clean state: full `apps/api` suite under `npm test` with a deliberately
populated `.env` → 516 suites / 6632 tests, 0 failures.

## Real-MongoDB specs skip unless you start one

Three families skip unless their variable names a server, and CI sets none
of them:
- under `src` (`npm test`): `*.mongo.spec.ts` read `QA_LOCAL_MONGO_URI`
  (loopback only, `src/test-support/local-mongo-uri.ts`), and
  `*.mongo.integration.spec.ts` read `MONGO_TEST_URI`;
- under `test` (`npm run test:e2e`, `test/jest-e2e.json`): the real-Mongo
  `*.e2e-spec.ts` read `MONGO_URI` or `QA_LOCAL_MONGO_URI`. Among them are
  the withdraw balance with its race, the payout parity check and the
  referral cap audit.

A green `npm test` says nothing about them, and it never runs a `test/` spec.
The e2e set-up does not load the setup file that neutralizes `.env` above.

From the repo root, `npm run test:mongo -w gogocash-api [-- <spec paths>]`
starts a throwaway local replica set and sets the three variables (and
`MONGO_REPLICA_SET=1`), plus `MISSING_ORDERS_NATIVE_MONGO_URI` to a database
of its own, since the missing-orders specs drop the database it names. It
runs the specs by path, those under `src` with `npm test` and those under
`test` with `npm run test:e2e`, then removes the server. Paths are relative
to apps/api, and a path that is not an existing spec file is refused before
anything starts. With no paths it runs every spec of the three families
that reads one of the variables. It exits 1 when a spec it was given did
not run or a spec file ran no test, and names the variable that spec reads
but the runner does not set. It reads jest's report after a failed run too,
so a skipped spec is named even when another spec fails, and the run keeps
jest's exit code. A test skipped inside a spec that ran is named too: it
needs such a variable (`gogocash-money-write`, section 10).
