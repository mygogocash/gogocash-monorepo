---
type: Runbook
title: Mutation testing
description: npm run mutation:changed runs StrykerJS on the API files a branch changed in audit, withdraw and point, before review. How to read a surviving mutant.
tags: [audience:internal, testing]
timestamp: 2026-11-15T00:00:00Z
---

# Mutation testing

A mutation run changes the code one small step at a time (a `>` becomes `>=`,
a condition becomes `false`, a block becomes empty) and runs the tests against
each change, called a mutant. A test that fails kills the mutant. A mutant that
every test passes has **survived**: the tests run that line but do not notice
when it changes. That is a weak test, found before review instead of by a
second reviewer (#6454).

## The command

Run it before asking for review, on a branch that is up to date with `main`:

```bash
git fetch origin main
npm run mutation:changed
npm run mutation:changed -- --budget-minutes 10
npm run mutation:changed -- --files apps/api/src/audit/script-inventory.ts
```

- It takes the names from `git diff --name-only origin/main...HEAD` (or
  `--files`, comma-separated) and keeps the API source files under
  `apps/api/src/audit/`, `apps/api/src/withdraw/` and `apps/api/src/point/`.
  Specs, `.d.ts` files and everything else are dropped. With nothing in scope it
  says so and exits 0 at once.
- `packages/contracts/src/money*` is out of scope: its tests run on `node:test`,
  and the Jest runner cannot run them (decision of 14 Nov 2026 on #6454).
- Each file is paired with its own spec files in the same folder:
  `<name>.spec.ts` and `<name>.<anything>.spec.ts`. A spec belongs to the
  longest source name it starts with, so `account-closure-payout.service.spec.ts`
  goes to `account-closure-payout.service.ts`, not to `account-closure-payout.ts`.
  Real-Mongo specs (`*.mongo.spec.ts`, `*.mongo.integration.spec.ts`) need a
  database and are never picked. A file with no spec of its own is named in the
  output and not mutated. A changed spec brings in the source file it belongs
  to, so a branch that only strengthens a test still gets its mutants run.
- Jest sees only those spec files. Stryker's Jest runner otherwise runs every
  spec that imports the file (`--findRelatedTests`); for a file such as
  `common/legacy-cron-gate.ts`, imported by 63 modules, that loads hundreds of
  specs into one process, which runs out of memory.
- Running mutants edits nothing in the checkout: Stryker works in a copy of
  `apps/api` under `.stryker-tmp/` at the repo root, and writes its incremental
  file and the HTML and JSON reports to `.stryker-reports/`. Both are
  git-ignored. A locked folder (`withdraw`, `point`) can be mutated for that
  reason. The copies of the other sources are byte for byte
  (`disableTypeChecks: false`): nothing type-checks the sandbox, and the audit
  scanners read those files as text. One run per checkout at a time: each run
  removes `.stryker-tmp/` when it ends.
- `--incremental`: a rerun reuses the result of every mutant whose code and
  covering tests did not change. Rerunning after a test fix is fast.
- Exit codes: 0 when the run finished, whatever the score (it reports, it does
  not block), or when nothing was in scope; Stryker's own code when it failed;
  2 for a usage or git error; 124 when the run went over the time budget
  (default 20 minutes) and was stopped.

## Run times

Measured on 15 Nov 2026 on the Mac Studio (18 cores, 64 GB, Node 26.13.0;
Stryker starts 17 test runners), each from an empty incremental file, with the
changed files of three merged PRs:

| PR | File mutated | Mutants | First run | Rerun, nothing changed | Score |
| --- | --- | --- | --- | --- | --- |
| #6287 | `audit/mixed-object-id-collections.ts` | 264 | 11 s | 3 s | 86.8% |
| #6372 | `audit/script-inventory.ts` | 786 | 9 min 39 s | 10 s | 79.7% |
| #6371 | `audit/transaction-inventory.ts` | 1,386 | 11 min 4 s | 6 s | 79.1% |

The time goes on static mutants (below): 83% of the mutants in
`script-inventory.ts` and 93% in `transaction-inventory.ts`, because both
specs run the scan at `describe` level. The default budget of 20 minutes covers
the largest of the three with room to spare on this machine; a smaller machine
needs a larger `--budget-minutes`.

## Reading the output

The clear-text report prints one block per surviving mutant, then a score
table. From the first run, on `apps/api/src/common/legacy-cron-gate.ts`:

```text
[Survived] BlockStatement
src/common/legacy-cron-gate.ts:38:16
-     return () => {
-       if (lockHolder === holder) lockHolder = null;
-     };
+     return () => {};
Tests ran:
    legacy-cron-gate ... lets only the registrant remove its own holder
```

- The first line is the kind of change (the mutator).
- The second is where, as `file:line:column`.
- The `-` lines are the code; the `+` lines are the mutant.
- `Tests ran` lists the tests that ran over that line (at most three), and all
  of them passed.

Here the remover returned by `registerSchedulerLockHolder` was emptied and the
test still passed. It checks that an old remover does not undo a later holder,
but never that a holder's own remover clears it. The fix is an assertion, not
a code change: register, remove, and expect the gate to read "not held".

For each surviving mutant, decide which of three it is:

1. **A missing assertion** (most of them). Write the test that fails for this
   mutant: run it against the mutated line by hand if that helps, then rerun
   `npm run mutation:changed`; the mutant should now be killed.
2. **Equivalent**: the mutant behaves the same as the code. In the same file,
   `lockHolder?.()` became `lockHolder()`. With no holder registered the call
   throws, and the `catch` around it returns `false`, the same answer as
   before. No test can kill it. Say so in the review notes.
3. **Refused by the type checker**: the run does not type-check (swc only
   strips types), so a mutant that `tsc` would reject still runs. The
   `lockHolder()` mutant above is also one of these (`lockHolder` may be
   `null`). The typecheck gate already catches it; it is not a test gap.

The other statuses in the table:

| Status | Meaning |
| --- | --- |
| Killed | A test failed for the mutant. |
| Timeout | The mutant made a test hang or run long; counted as killed. |
| Survived | Every test that ran over the line passed. |
| No coverage | No test runs that line at all. Weaker than a survivor. |
| Runtime / compile error | The mutant could not run; not counted in the score. |

The score is killed plus timeout over all valid mutants. There is no blocking
threshold yet: two weeks of reports come first, then a threshold proposal for
Fronk (#6454).

**Static mutants.** Stryker warns about mutants in code that runs while a
module loads (module-level constants, and a scan run at `describe` level).
Each one needs a fresh module load and every test, so they take most of the
time. They are kept on purpose: the scanners keep their patterns in
module-level constants, which is where a weak test matters most.

## Known limits

- A spec that reads its own location stops the run.
  `audit/mixed-object-id-paths.spec.ts` matches stack frames against
  `apps/api/src/`; in Stryker's copy the path is `.stryker-tmp/sandbox-xxxx/src/`,
  the runtime check finds no `@Prop`, and Stryker stops with "There were failed
  tests in the initial test run" before any mutant runs.
- Only a file's own specs count. A file tested from a spec elsewhere is either
  named as having no spec, or shows survivors that the other spec would kill.
- Each sandbox (`.stryker-tmp/sandbox-xxxx`) sits two levels below the repo
  root, as `apps/api` does, so a scanner that finds the repo root as
  `<api root>/../..` still reads the real repo. Do not move `tempDirName`
  deeper.
- Stryker's tsconfig step imports `typescript` from the repo root, where it is
  the TypeScript 6 alias that still has the JS API
  (`scripts/dependency-hygiene.test.mjs` pins it). Run Stryker through this
  command, not `npx -p @stryker-mutator/core`: under `npx` there is no
  `typescript` next to it and the run stops with `ERR_MODULE_NOT_FOUND`.

## Files

- `scripts/mutation-changed.mjs`, with its tests in
  `scripts/mutation-changed.test.mjs` (part of `npm run test:delivery-scripts`).
- `scripts/mutation/stryker.config.mjs`: the Jest runner, the API's Jest config
  (`apps/api/package.json`), `--experimental-vm-modules` for the test runner
  processes, the sandbox and report folders.
- `@stryker-mutator/core` and `@stryker-mutator/jest-runner`, both exactly
  10.1.1, root devDependencies.
