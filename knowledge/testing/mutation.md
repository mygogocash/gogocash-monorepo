---
type: Runbook
title: Mutation testing
description: npm run mutation:changed runs StrykerJS on the API files a branch changed in audit, withdraw and point, before review, and an advisory CI job reports the score on pull requests. How to read a surviving mutant.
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
npm run mutation:changed -- --concurrency 4
npm run mutation:changed -- --files apps/api/src/audit/script-inventory.ts
npm run mutation:changed -- --files apps/api/src/point/point.service.ts:534-554
npm run mutation:changed -- --summary mutation-summary.md
```

- It takes the names from `git diff --name-only origin/main...HEAD` (or
  `--files`, comma-separated) and keeps the API source files under
  `apps/api/src/audit/`, `apps/api/src/withdraw/` and `apps/api/src/point/`.
  Specs, `.d.ts` files and everything else are dropped. With nothing in scope it
  says so and exits 0 at once.
- **Only the changed lines.** A changed source is mutated on the lines the
  branch adds, from `git diff -U0 -M origin/main...HEAD` over the three
  folders, passed to Stryker as `--mutate src/x.ts:12-14` (its
  `file:startLine-endLine` form; a mutant must lie wholly inside a range). A
  source whose change only deletes lines, or only renames it, has nothing to
  mutate and is named (`has no added or changed line`). A source that a changed
  spec brings in is mutated whole. `--files file.ts:12-14` gives a range by
  hand; a `--files` entry without one is mutated whole.
- **What cannot fit is skipped first.** Before Stryker starts, the mutants are
  counted with Stryker's own instrumenter, which takes under a second (0.2 s
  for `withdraw.service.ts`, 5,032 mutants whole). Files are kept, smallest
  first, while the total fits 80% of the budget at the slowest rates measured
  on the CI runner with the 60 s mutant timeout:
  - 4 mutants per test runner per minute, from `audit/script-inventory.ts`
    (mostly static mutants);
  - 2 in `withdraw/`, from `withdraw.service.ts` (up to nine specs and 535
    tests; 21 mutants in an 80.6 s mutant phase, 287 in 12 min 15 s).

  A file past that is named with its count (`would not fit`). A file whose lines hold no mutant
  (imports, types, comments) is named too (`no mutant in the lines to mutate`).
  If the count itself fails, the run goes on and the budget still stops it.
- `packages/contracts/src/money*` is out of scope: its tests run on `node:test`,
  and the Jest runner cannot run them (decision of 14 Nov 2026 on #6454).
- Each file is paired with its own spec files in the same folder:
  `<name>.spec.ts` and `<name>.<anything>.spec.ts`. A spec belongs to the
  longest source name it starts with, so `account-closure-payout.service.spec.ts`
  goes to `account-closure-payout.service.ts`, not to `account-closure-payout.ts`.
  Real-Mongo specs (`*.mongo.spec.ts`, `*.mongo.integration.spec.ts`) need a
  database and are never picked. A changed spec brings in the source file it
  belongs to, so a branch that only strengthens a test still gets its mutants
  run.
- In `withdraw/` and `point/`, where a module is often tested from a spec named
  after another one, the specs in the same folder that import `./<name>` (with
  `import`, `require`, `import()` or `jest.mock`) are paired too, at most 8 per
  file: those named most like the file first (the longest shared start of the
  name), then alphabetical. The output says how many more were left out. There,
  a changed spec with no source of its own brings in the sources beside it that
  it imports (`withdraw.wallet-ledger.spec.ts` brings in `withdraw.service.ts`).
- A spec that cannot run in Stryker's copy of `apps/api` is left out of the run
  and named (`left out of the run`):
  - a relative import that climbs out of `apps/api` but not up to the repo
    root. From `apps/api/src/withdraw/`, `../../../app/src/...` is
    `apps/app/...` here but `.stryker-tmp/app/...` in the copy, so the first
    test run fails with `MODULE_NOT_FOUND`. An import of
    `../../../../packages/...` reaches the repo root from both places and
    stays;
  - `audit/mixed-object-id-paths.spec.ts`, which reads its own location.

  Today that leaves out `withdraw.wallet-ledger`, `withdraw-held-orders`,
  `withdraw-list-check-held-pending` and `member-withdraw.contract` (all four
  import `apps/app`), plus the audit spec. A test reads the repo and fails when
  that list changes. A left-out spec takes none of the 8 importer places. A
  source left with no other spec is named (`has no spec that can run in
  Stryker's copy`).
- Nothing in scope is dropped silently. The output names a source with no spec
  (`has no spec file of its own`), a changed spec with no source of its own
  (`is a spec with no source file of its own`), and a name with characters
  Stryker cannot take, such as a space or a name git quotes (`skipped`). Only
  when nothing at all was in scope does it say `nothing in scope`.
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
  covering tests did not change. Rerunning after a test fix is fast. Each set
  of files and line ranges keeps its own incremental file
  (`incremental-<hash>.json`), because Stryker lists every file of an
  incremental report in its score table. It also keeps a report's mutants that
  lie outside the current range: with one shared file, a run on one branch
  showed an earlier run's files too. Stryker does not see a change in a file it
  does not mutate, such as a helper the code imports. After such a change,
  delete `.stryker-reports/incremental-*.json` before trusting a rerun.
- `--concurrency N` (or `N%`) is passed to Stryker as its worker count. The
  default is `50%` of the cores, so the machine stays usable; Stryker's own
  default is all cores but one.
- `--summary FILE` appends the outcome and the score table to `FILE`, in
  Markdown (the CI job passes its job summary; see below).
- Exit codes: 0 when the run finished, whatever the score (it reports, it does
  not block), or when nothing was in scope; Stryker's own code when it failed;
  2 for a usage or git error, or a summary it could not write; 124 when the run
  went over the time budget (default 40 minutes) and was stopped. Stryker saves
  a partial incremental file when it is stopped.

## Run times

Measured on 15 Nov 2026 on the Mac Studio (18 cores, 64 GB, Node 26.13.0),
each from an empty incremental file, with the changed files of three merged
PRs. The first round ran 17 test runners (Stryker's own default, before this
command set half the cores); the second ran the default, 9:

| PR | File mutated | Mutants | 17 runners | 9 runners (default) | Rerun, nothing changed (17) | Score |
| --- | --- | --- | --- | --- | --- | --- |
| #6287 | `audit/mixed-object-id-collections.ts` | 264 | 11 s | 13 s | 3 s | 86.8% |
| #6372 | `audit/script-inventory.ts` | 786 | 9 min 39 s | 18 min 16 s | 10 s | 79.7 to 80.3% |
| #6371 | `audit/transaction-inventory.ts` | 1,386 | 11 min 4 s | not measured | 6 s | 79.1% |

The 9-runner round shared the machine with other work (load average 19 to 30
on 18 cores), so its times are high, and a busy machine also turns more
mutants into timeouts, which moves the score a little. The time goes on static
mutants (below): 83% of the mutants in `script-inventory.ts` and 93% in
`transaction-inventory.ts`, because both specs run the scan at `describe`
level. The default budget of 40 minutes covers these at the default
concurrency; on a smaller machine give a larger `--budget-minutes`, or more
`--concurrency` on an idle one.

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
| Timeout | The run did not finish within its timer: a hang, or a run too slow for the timer. Counted as detected, as Stryker does; the summary shows timeouts apart from kills. |
| Survived | Every test that ran over the line passed. |
| No coverage | No test runs that line at all. Weaker than a survivor. |
| Runtime / compile error | The mutant could not run; not counted in the score. |

The score is killed plus timeout over all valid mutants. There is no blocking
threshold yet: two weeks of reports come first, then a threshold proposal for
Fronk (#6454).

**Timeouts.** Stryker gives each mutant run a timer of 1.5 × the covering
tests' net time, plus `timeoutMS`, plus the dry run's overhead (the Jest start
it measured once, alone). With Stryker's default `timeoutMS` of 5,000, a run on
a busy runner timed out because its Jest reload took longer than that, and a
timeout counts as detected. So the CI score read high:

| Sample | Default timeout on the runner | Same run, no practical timeout | Mac |
| --- | --- | --- | --- |
| `withdraw.service.ts`, #6491's lines (21 mutants) | 85.7%: 16 timed out at 17.2 s | 42.9%: 9 killed, 12 survived | the same 21 statuses |
| `point.service.ts`, #6234's lines (8 mutants) | all 8 timed out at 13.0 s | 8 killed | 8 killed |

`scripts/mutation/stryker.config.mjs` now sets `timeoutMS` to 60,000. On the
runner, 15,000 still left 8 timeouts on the withdraw lines, while 30,000 and
above gave both samples the Mac's statuses mutant for mutant; 60,000 is twice
that. Real hangs end sooner:

- Stryker's hit limit stops an infinite loop. A probe that turned `i++` into
  `i--` ended as Timeout ("Hit limit reached (501/500)") in under 0.5 s.
- Jest's 5 s test timeout fails a promise that never settles. In the same
  probe that mutant was killed at 5.0 s.

The 60 s timer is the backstop for anything else, well inside the budget.

A recorded app that did not boot is not a kill. A failure that says
`recorded app boot timed out after 60s in phase "..."` (the harness's own
timeout, `useRecordedApp`), and a Timeout on a run that boots the recorded
app, usually mean the machine was busy: twelve boots on one mongod take about
51 s. Count it as inconclusive, never as a kill, and rerun quiet (#6769). A
boot that times out again on a quiet machine is stuck for real, not slow: the
phase the message names is where to look.

**Static mutants.** Stryker warns about mutants in code that runs while a
module loads (module-level constants, and a scan run at `describe` level).
Each one needs a fresh module load and every test, so they take most of the
time. They are kept on purpose: the scanners keep their patterns in
module-level constants, which is where a weak test matters most.

## In CI: the advisory report

The `mutation · advisory report` job in `.depot/workflows/ci.yml` (#6454 Part
2) runs the same command on every pull request that changes a file under
`apps/api/src/audit/`, `apps/api/src/withdraw/` or `apps/api/src/point/`:

- The `mutation` area in `scripts/ci/areas.json` is its path filter. Its paths
  are the wrapper's `IN_SCOPE_DIRS`; `scripts/mutation-changed.test.mjs` fails
  when the two differ. A push to `main` does not run it: `origin/main...HEAD`
  is empty there.
- The checkout fetches full history (`fetch-depth: 0`): the names come from
  `git diff origin/main...HEAD`, which needs the merge base, and a shallow clone
  makes the wrapper exit 2.
- It runs on `depot-ubuntu-24.04-8` (8 vCPU, 32 GB), with `--concurrency 100%`
  because the runner does nothing else. It has `--budget-minutes 30` inside a
  40-minute job timeout; the budget is the per-run cost ceiling, and raising it
  is Fronk's call.
- Whole files measured there on 15 Nov 2026, before the run was narrowed to
  changed lines, at Stryker's default timeout:

  | File | Mutants | Time |
  | --- | ---: | ---: |
  | `audit/script-inventory.ts` | 786 | 20 min 7 s |
  | `audit/transaction-inventory.ts` | 1,386 | 22 min 43 s |
  | `audit/mixed-object-id-collections.ts` | 264 | 13 s |

  CPU averaged 92 to 95% and memory peaked at 46%. With the 60 s mutant
  timeout (below), `script-inventory.ts` took 24 min 5 s. That is 4.08
  mutants per runner-minute, which sets the fit check's rate of 4, and its
  score fell from 77.7% to 64.6%: 111 false timeouts became survivors. Whole,
  `withdraw/withdraw.service.ts` (5,032 mutants) and `point/point.service.ts`
  (3,117) could not finish in any affordable budget.
- On the lines their last pull requests added, at 8 runners with the 60 s
  timeout (15 Nov 2026):
  - `withdraw.service.ts` (#6491): 22 ranges, 21 mutants, 9 specs, 535 tests.
    Score 42.9% (9 killed, 12 survived, 0 timed out), the same 21 statuses on
    the runner and the Mac. Stryker took 1 min 35 s on the runner and 56 s on
    the Mac. Before the sandbox fix this file failed in 14 s on
    `withdraw.wallet-ledger.spec.ts`.
  - `point.service.ts` (#6234): 2 ranges, 8 mutants, 8 killed (100%). It took
    24 s on the runner and 17 s on the Mac.
- The whole-file scores above, from the large scanners, were measured at the
  default timeout and read high for the same reason; they were also taken on a
  newer `main` than Part 1's Mac numbers (the scanners read the repo). Set a
  threshold from CI reports taken with this timeout.
- `--summary "$GITHUB_STEP_SUMMARY"` writes the outcome to the job summary: the
  score table (one row per file and a total, with the same score as Stryker's
  own table; killed and timed out in separate columns, and a line saying the
  score counts a timeout as detected, as Stryker does), up to 30 undetected
  mutants (`file:line:column`, mutator, survived
  or no coverage), and what was left out and why. A run with no score says why:
  nothing in scope, no spec, over the budget, Stryker failed, or the changed
  files could not be listed. The full clear-text report, with the code of each
  mutant, is in the job log.
- The HTML and JSON reports are uploaded as the `mutation-report-<sha>`
  artifact, kept 14 days.
- **Advisory.** The job is not a need of `CI / CI gate`, and the run step is
  `continue-on-error`: a low score, a Stryker failure or a run over budget shows
  as a warning, never a red gate. `scripts/ci-workflows.test.mjs` fails if the
  gate comes to depend on it. Fronk sets a blocking threshold after two weeks of
  reports, in a later `.depot/` change.
- Stryker's incremental files (`.stryker-reports/incremental-*.json`) are
  cached per pull request (`actions/cache/restore` before the run and
  `actions/cache/save` after it, key
  `mutation-incremental-pr<number>-<sha>`, restored only from the same pull
  request number; a branch name could be another's prefix, as in
  `...-6503` and `...-6503-r2`). A push that leaves the changed lines alone,
  such as a rebase or a doc fix, reuses those results. It costs about the
  install and the initial test run. New or moved lines are a new range set,
  with a file of its own.
- **A reused result can be stale.** Stryker reuses a mutant's result when the
  mutated code and its covering tests are unchanged, but it does not see a
  change in a file it does not mutate, such as a helper the code imports. CI
  never deletes the incremental files within a pull request (the local advice
  above). So after a change to such a helper, a reused CI result may describe
  the old helper. The log says how many results were reused (`N of M mutant
  result(s) are reused`). For a fresh result, run `npm run mutation:changed`
  locally after deleting `.stryker-reports/incremental-*.json`. A new pull
  request also starts with none.
- **Kill switch, no pull request needed:**
  `depot ci vars add MUTATION_REPORT --repo mygogocash/gogocash-monorepo --value off`
  skips the job from the next run (its `if:` reads
  `vars.MUTATION_REPORT != 'off'`). `depot ci vars remove MUTATION_REPORT`
  turns it back on. Depot CI reads `vars` in a job `if:`; this was checked on
  15 Nov 2026 with a set and an unset variable.
- **7-day spend check:** 7 days after the job first runs, read the real Depot
  spend for `mutation · advisory report`. If it runs above $200 a month, turn
  it off with the kill switch and take it back to Fronk.
- Automerge (`.depot/workflows/automerge.yml`) ignores this check by its exact
  name, `CI / mutation · advisory report`: it gates nothing, and a run can last
  longer than automerge's poll window. Every other advisory check still counts.
- It needs no secret.

## Known limits

- A spec that reads its own location fails in Stryker's copy.
  `audit/mixed-object-id-paths.spec.ts` matches stack frames against
  `apps/api/src/`, but in the copy the path is `.stryker-tmp/sandbox-xxxx/src/`,
  so the runtime check finds no `@Prop`. It is left out by name, and so its
  file has no runnable spec. A new spec like it is caught only when its first
  run fails with "There were failed tests in the initial test run"; add it to
  `SANDBOX_BROKEN_SPECS` in `scripts/mutation-changed.mjs`.
- The import check reads a spec's own imports, not those of the helpers it
  imports. A helper inside `apps/api` that imports `apps/app` still breaks the
  initial test run.
- Only specs in the same folder count: a file's own specs, and in `withdraw/`
  and `point/` up to 8 more that import it. A file tested only from a spec in
  another folder, or past the bound, is either named as having no spec, or shows
  survivors that the other spec would kill.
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
  `scripts/mutation-changed.test.mjs` (part of `npm run test:delivery-scripts`,
  which runs when `scripts/**` or the root `package.json` changes).
- `scripts/mutation/stryker.config.mjs`: the Jest runner, the API's Jest config
  (`apps/api/package.json`), `--experimental-vm-modules` for the test runner
  processes, the sandbox and report folders.
- `@stryker-mutator/core` and `@stryker-mutator/jest-runner`, both exactly
  10.1.1, root devDependencies.
- The CI job: `mutation` in `.depot/workflows/ci.yml`, its path filter in
  `scripts/ci/areas.json`, its contract in `scripts/ci-workflows.test.mjs`. A
  change to either is a `.depot/` change, which is Fronk's merge.
- `apps/api/Dockerfile` deletes every folder only Stryker needs in its build
  stage, so the API image does not carry them (the image installs dev
  dependencies and copies `node_modules` into the runtime, which Trivy scans
  before a promote). `scripts/dependency-hygiene.test.mjs` derives that list
  from `package-lock.json` and fails when it drifts, in both directions: a
  Stryker bump that adds a package, and a production dependency that comes to
  need one of the deleted folders (which would otherwise be deleted from the
  image and break the API on boot). It runs on every pull request and every
  push, because such a change touches only `apps/api/package.json` and the
  lockfile. After either, set the `RUN rm -rf` list to what the test expects.
