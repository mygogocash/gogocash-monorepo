---
name: gogocash-ship-pr
description: >
  Commit, push and open a PR on mygogocash/gogocash-monorepo, and optionally
  merge it and clean up. Use when the founder says "commit+pr", "commit+pr to
  main", "if ci pass merge it", "cleanup worktree and branch", "combine into 1
  pr", or asks whether finished work has been committed yet.
---

# Ship a PR: commit → push → PR → (merge) → (cleanup)

Merge and promote rules: `gogocash-promote`. Red CI: `gogocash-depot-ci`.

## What the words authorise

| Founder says | Do | Do not |
| --- | --- | --- |
| `commit+pr` | Commit, push, and open a **Draft** PR, every PR. cursor[bot] merges a green PR that is ready (#5138), so mark it ready only right before the merge (section 4) | Merge, or mark it ready |
| `… if ci pass merge it` | Also merge once `CI / CI gate` succeeds on a head that contains `origin/main` (section 4). **Do not ask again.** Money, security or privacy PR: only after its fresh review passes too | Merge while the gate is red, queued, or missing, or the branch is behind `main` |
| `… cleanup worktree and branch` | Also delete the remote and local branch, the worktree, and this session's leftovers | Leave "that one too" for them to point out |
| a bare "yes" to a multi-option question | Only the reversible option | Push, merge, or restart anything |

Promotion to preview or production is a separate instruction.

## 1. Scope and account

- List everything finished but not yet in a PR: `git status --short` and
  `git log origin/main..HEAD --oneline`. Prefer **one PR** when the counted
  diff stays small. Run `node scripts/pr-size.mjs` (advisory; exits 0 on size
  findings). At ≥ ~400 counted lines (excl. lockfiles/generated), **split into
  stacked, verifiable units** instead of one giant PR — see
  `knowledge/delivery/stacked-prs.md`. Put a `## Stack` block in every PR body
  (order, base branch, depends-on / unlocks). Do not open a new PR stacked on
  another open PR for the same card (`Part of #N`); wait until that PR merges,
  then branch from `main`. Stage explicit paths only.
- **CI note:** Depot `ci.yml` / `devsecops.yml` only run for PRs into `main`.
  Upper stack layers (base = another branch) get no CI until they retarget
  `main` or the founder opts into CI-on-all-bases (Depot cost). Do **not**
  widen those workflow branch filters yourself.
- The `gh` account flips back to `kunanon-ui`, which cannot see the repo:

```bash
gh auth switch --user KunanonJ && gh auth setup-git
export GH_TOKEN="$(gh auth token --user KunanonJ)"
gh api repos/mygogocash/gogocash-monorepo --jq .permissions.push   # true
```

## 2. Commit and push

- **Branch:** `git switch -c <type>/<area>-<slug> --no-track`. A branch that
  tracks `origin/main` makes a plain push die with "upstream branch does not
  match".
- **Subject:** `type(scope): outcome`. The body is prose:
  1. the problem;
  2. the fix per surface (API / App / Admin);
  3. scope negations ("No new route, no payout change");
  4. the pinning test;
  5. `JS-only, OTA` or `needs a native build`;
  6. the flag posture;
  7. `Part of #N`.
- **`node_modules`:** run `bun install` in each worktree (`npm ci` also works,
  and CI still runs it), after `rm -f bun.lock bun.lockb`: Bun reads a leftover
  one instead of `package-lock.json`. On a branch that changes `package-lock.json`
  or the `trustedDependencies` or `allowScripts` list in the root `package.json`,
  run `npm ci` instead: Bun runs install scripts by package name, npm by exact
  version. Retry the install once after a network or timeout error. A
  lockfile that does not match `package.json` is a bug to fix, not a retry:
  `bun install` fails on it like `npm ci`. Add or bump dependencies with npm,
  not `bun add` (Bun refuses it): `package-lock.json` is still the only
  lockfile. Never symlink `node_modules`
  to another worktree: its workspace links
  (`@gogocash/contracts -> ../../packages/contracts`) then resolve to that
  worktree's source, so the gate tests code that is not yours.
- **Stale base first:** run the section 4 check before the push that starts the
  gate. A branch that is behind spends a whole gate cycle for nothing.
- **Push:** `git push -u origin <branch>` in the background. Do not wait for
  the machine load to drop. `.githooks/pre-push` never reads the load average
  and never retries (there is no `.husky` directory; `scripts/setup-git-hooks.mjs`
  sets `core.hooksPath` to `.githooks`). Many agents share this machine, so a
  load wait rarely ends, and agents that waited deadlocked (#5307).
  The hook chooses areas from `git diff --name-only <merge-base with the
  remote's main>..HEAD` through `scripts/ci/touched-areas.mjs`. An `apps/app`
  change then runs `npm run typecheck` and `npm run test:coverage` for
  `@gogocash/mobile`. An `apps/api` change runs typecheck and `lint:ci` only;
  the full api suite stays on Depot CI. An `apps/admin` change runs typecheck,
  `lint:ci` and `test:coverage`. Every push also runs hidden-code, agent-doctor,
  dependency hygiene, the DoS acceptance check, knip and `check:links`. Those
  commands read the checkout, so do not edit while the hook runs. The hook has
  no timer of its own. Its `run` helper hides the command's output and exits 1
  with `FAILED: <command>`; run that command to see why.
- **Bounded retries.** The hook does not retry. If the push fails because the
  agent's own command timed out, or because a test fails in the hook and passes
  when run alone (or a different workspace fails on each try), retry the push
  at most 3 times after the first attempt (4 attempts in all), waiting 2
  minutes between attempts. Then stop. After a timeout, first run the
  **Confirm it landed** check below: a push whose command timed out may still
  have reached the remote, and that is done, not a retry. If the check fails,
  the backgrounded push and its hook may still be running, so a failed check
  alone does not mean the push failed. Before any retry, look for an
  in-flight push or hook on this checkout:
  `pgrep -fl 'git push|\.githooks/pre-push'`, then
  `lsof -a -d cwd -p <pid> -Fn` to see which checkout each one is in. If one
  is running here, wait for it to exit and run **Confirm it landed** again,
  or kill it and its hook's children (`pkill -P <hook pid>`, then the hook
  and the push) before retrying. Never start a second push on a checkout
  whose earlier push is still running: two hooks on one checkout compete for
  it and can fail each other. A
  subagent hands the branch, the SHA, the failing step and the failing test
  names to the main session; the main session reports the same to the founder.
  A test that also fails when run alone is a bug to fix, not a retry. An
  agent-doctor failure means run the printed fix and push once that finishes;
  it is not one of the 3 flaky retries. The printed fix is `npm ci` when the
  branch changes `package-lock.json` or the `trustedDependencies` or `allowScripts`
  list in the root `package.json` (compared with the merge base with `origin/main`),
  when that cannot be told (no `origin/main`, a shallow clone), or when Bun is not
  on PATH; otherwise it is `bun install`. Bun runs install scripts by package name
  and npm by exact version, which is why a branch that changes any of them gets
  `npm ci`. With Bun on PATH, a leftover `bun.lock` or `bun.lockb` puts
  `rm -f <the file or files> &&` in front of every install fix it prints, `npm ci`
  included. No `--no-verify` unless the founder says so.
- **Confirm it landed.** Exit codes lie here:
  `git fetch origin <branch> && test "$(git rev-parse HEAD)" = "$(git rev-parse origin/<branch>)"`

## 3. Open the PR

```bash
gh pr create --draft --repo mygogocash/gogocash-monorepo --base main --head <branch> \
  --title "<commit subject>" --body-file /tmp/pr-<branch>.md
```

Body:
- `## Risk tier`: paste the output of
  `node scripts/risk-tier.mjs --base origin/main` (SUGGESTED labels only —
  never auto-apply them with `gh label` / the API).
- `## What`: the change per surface, OTA or native, and the flag posture.
- `## Blast radius` / `## Test-first evidence` / `## Proof artifacts` as in
  `.github/pull_request_template.md`.
- `## Verification`: each command with its PASS/FAIL count, plus RED-before-GREEN
  evidence.
- `## Proof`: attach verify-gogocash artifacts (screenshots / short video /
  `verdict.md` / test stdout) from gitignored `.verify-evidence/<branch>/`.
  Run `node .cursor/skills/verify-gogocash/scripts/doctor.mjs` then the matching
  drive helper (admin sign-in is the default smoke). Done means proof on the
  PR, not a prose claim. Mirror skill: `.claude/skills/gogocash-verify/`.
- The attribution line.

Link the PR to the T3 thread when `link_pull_request` exists.

## 4. Merge on green

A new PR's rollup starts **empty** and reads as all-green. `gh pr checks
--watch` has the same flaw. A read of the gate by name alone is no better: any
Depot job token can post a run named `CI / CI gate` (as app 219785, Depot Code
Access), and `filter=latest` hides an earlier gate run that failed. Poll the
gate with the pinned reader:

```bash
.claude/skills/gogocash-card-delivery/scripts/gate.sh <n>
```

It prints `<n> <head-sha> <status> <conclusion>` for the gate on that exact
head. It counts only runs from the apps in the `.depot/check-run-apps.json` of
the checkout that holds the script; for a PR that changes that file, run it
from a checkout of `main`. If any accepted gate run failed or is still running,
that is what it prints. Keep polling until it prints `completed success`.
`none` means the gate has not started, or only another app posted one. `ERROR`
means the read failed: never a pass. If it fails, fix it, push, and poll again.

**Wait only for the checks a merge needs.** Of the check runs on the exact
head, a merge waits for three: `gate.sh` prints `completed success`;
CodeRabbit has reviewed that head with no open Critical or Major (founder rule
of 4 Dec 2026: CodeRabbit is the merge gate, and Greptile is advisory); and
`DevSecOps / Release readiness · DevSecOps` passed, so a scanner finding never
reaches `main` and blocks promotion. Read that last check the way `gate.sh`
reads the gate and `scripts/release-readiness.mjs` reads it for promotion:
every run of that name on the head, counting only runs from the apps in
`.depot/check-run-apps.json` and never 219785 (Depot Code Access, which any job
token can write as), and hold the merge while an accepted run is pending or
failed. A money, security or privacy PR still needs its fresh review first
(the section below). Poll these side by side. Do not wait for every check run
on the head to complete (a loop on
`[.check_runs[] | select(.status != "completed")] | length`): advisory checks
can run far longer than the gate. `CI / mutation · advisory report` has a
30-minute budget and a 40-minute timeout on any pull request that touches
`apps/api/src/{audit,withdraw,point}` (77 of 582 merges, 28 Nov to 12 Dec), and
`risk-tier`, perf budgets and Greptile gate nothing. A red advisory check does
not hold the merge: read its summary when it finishes and name it in the
close-out note. Every push reruns CI, so fix all of a CodeRabbit round's
findings in one push.

**Stale base.** A PR green on its own head can still break `main` after `main`
moves (#5318 review, H1: a test that landed 32 s after the gate passed turned
the merged tree red). The founder agreed on 2 Nov to require up-to-date
branches (R139), but the org is on GitHub Free: branch protection and rulesets
return 403 "Upgrade to GitHub Pro", so that setting needs a paid plan, and
`mergeStateStatus` never says `BEHIND` (#5284 read `CLEAN` 17 commits behind
on 2 Nov). This git check is the only guard:

```bash
git fetch origin main && git merge-base --is-ancestor origin/main <head-sha>
```

Run it with `HEAD` before the push that starts the gate (section 2), and again
in the merge command below. If it fails, merge `origin/main` into the branch, push,
poll the gate on the **new** head, and run it again. `main` can move while that
gate runs, so repeat until the check passes with no new merge.

After resolving a conflict, check no markers remain before `git add`, chained
with `&&`: `! grep -nE '^(<{7}|\|{7}|>{7})( |$)' <files> && git add <files>`.
The pre-commit hook refuses staged markers, and CI refuses markers in the lines
a PR adds, which also catches a rebase or a `--no-verify` commit
(`scripts/check-conflict-markers.mjs`).

**Generated inventories.** The call-site lists are per-file shards under
`docs/migration/call-sites/` (#6982), so two PRs that touch different source
files merge without a conflict. Two PRs that edit the same source file
conflict on that file's shard, or merge cleanly into a shard that is wrong by
one, which `every shard matches the scan` fails. The rows files
(`call-sites.rows.jsonl` and `stage-1-modules.rows.jsonl`) are `--totals` only
and are not what a Part commits. The Mongo feature inventory is still per-file
rows in one file (`docs/migration/mongo-feature-inventory.rows.jsonl`): two
PRs on different files merge cleanly, but a new file's row that lands directly
before a row another PR changed still conflicts. Never merge a generated shard
or list by hand. After EVERY merge of `main`, conflict or not, regenerate from
the merged code and check `git status`. On a conflict, take either side first.

```bash
npm run audit:call-sites -w gogocash-api
npm run audit:mongo-feature-inventory -w gogocash-api
npm run audit:transaction-inventory -w gogocash-api
npm test -w gogocash-api -- --no-cache src/audit
```

Do not commit the totals files (`call-sites.md`, `stage-1-modules.md`,
`mongo-feature-inventory.md`, `*.totals.json`) in an ordinary PR: the plain
commands do not write them. They are refreshed with
`npm run audit:call-sites -w gogocash-api -- --totals` and
`npm run audit:mongo-feature-inventory -w gogocash-api -- --totals` only in the
last PR of a merge batch.

A branch built before the Mongo feature inventory was split still carries
`docs/migration/mongo-feature-inventory.json`. After merging `main`, remove it
(`git rm`) if the merge left it, take `main`'s copy of the page
`mongo-feature-inventory.md` if the merge reports a conflict there, run the
plain command, and commit the rows file.

If `MODULES_BEHIND_THE_LAYER` in `scripts/lint-model-injection.mjs` conflicts,
keep both sides' entries and run `node scripts/lint-model-injection.mjs`.
Pushing that merge also starts CI on a PR whose own push started none
(`gogocash-depot-ci`, "CI did not start").

Then check the base once more, mark it ready and merge, bound to the full SHA
whose gate you polled:

```bash
git fetch origin main && git merge-base --is-ancestor origin/main <head-sha> \
  && gh pr ready <n> && gh pr merge <n> --squash --match-head-commit <head-sha>
```

If the check fails here, nothing was marked ready: merge `origin/main` and go
round again.

If the merge does not land (`gh pr view <n> --json state` is not `MERGED`), put
it back to Draft at once: `gh pr ready <n> --undo`.

### Several PRs in one go

`ci.yml` concurrency is `ci-${{ github.head_ref || github.sha }}` with
`cancel-in-progress: true`. PR pushes key on the branch (`head_ref`), so a newer
push cancels that PR's older run. Main pushes key on the commit SHA (`head_ref`
is empty), so one main commit never cancels another. Path filters still compare
each push against its parent only. Merge four PRs within a minute and the tip's
green gate tests only the last PR's paths. After the tip's gate finishes, re-run
the cancelled PR build whose filter covers the rest (a root `package.json`
change schedules every area):

```bash
depot ci workflow list --org rf185j2sr5 --repo mygogocash/gogocash-monorepo --sha <prefix> -o json
depot ci rerun <run_id> --workflow <workflow_id> --org rf185j2sr5
```

Re-running before the tip finishes cancels the tip. A later push to `main`
cancels the re-run, but jobs that already finished still count, so read the
per-job check-runs. The re-run reuses the gate's check-run id; poll on
`started_at`, not on the id.

## Money, security and privacy PRs

Founder rule (26 Oct 2026): CI turns green long before a review round finishes,
and a green ready PR gets merged from the GitHub page. #4085 merged with a known
HIGH bug that way.

1. It opens as a Draft, like every PR (`gh pr ready <n> --undo` if it was
   not). GitHub disables Merge on drafts; CI still runs.
2. Run a fresh-context review (a separate agent that has not seen your
   reasoning). Give it the diff, the facts, and what to attack. It writes its
   report to a file and returns a short verdict.
3. Fix its findings, then run round 2 on the fix commit. Fixes can break things
   too.
4. When the review passes **and** the gate is green, update the PR body with
   both. Then the founder's merge words apply, and section 4 marks it ready
   right before the merge.

Prove the tests are not confirming their own premise: break each piece of the
fix on purpose and check that a test goes red. Restore from a backup copy, not
`git checkout`. A broken mutant that does not compile proves nothing; compare
the total test count with a clean run.

## 5. Cleanup

Do this only after `gh pr view <n> --json state` shows `MERGED`.

1. Delete the remote branch.
2. Delete the local branch with `-D`. A squash is not an ancestor, so `-d`
   refuses.
3. Delete what this session created: `/tmp` scratch, other merged session
   branches, recovered copies.
4. Last: `git -C <primary checkout> worktree remove <path>`.

Report each deletion.

## Handoff

- The PR URL, the merge SHA, and the gate result.
- **OTA, or an iOS/Android build needed?** (`gogocash-ota-vs-native`)
- Whether promote is still pending.
- What was cleaned up.
