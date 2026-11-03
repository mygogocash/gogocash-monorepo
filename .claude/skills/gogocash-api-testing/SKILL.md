---
name: gogocash-api-testing
description: >
  Run the apps/api Jest test suite correctly. Use whenever running, debugging, or
  reporting on apps/api tests — especially if suites "fail locally but pass in
  CI", or a CLI-guard / dotenv spec behaves differently on your machine than in
  CI, or a *.mongo.integration.spec.ts reports "skipped".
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

`*.mongo.integration.spec.ts` skip unless `MONGO_TEST_URI` names a replica set,
and CI does not set it. From the repo root, `npm run test:mongo -w gogocash-api`
starts a throwaway local replica set, runs them with `npm test`, and removes it
(`gogocash-money-write`, section 10).
