---
name: gogocash-swarm
description: >
  Hand-run only: start it with /gogocash-swarm; the model never loads it on its
  own. Fans out at most 3 workers over slices of one job, or races them on one
  brief, at one pinned commit, then drains them and returns one report in which
  every result names its commit and method. Use it when the founder asks for a
  swarm, parallel coverage, a race or a gauntlet. A swarm opens no PR. Adapted
  from cursor/plugins pstack swarm (MIT).
disable-model-invocation: true
---

# Swarm

Adapted from cursor/plugins `harness/pstack/claude-code/skills/swarm/SKILL.md` at commit `86f7cde` (blob `0848ef8`), MIT. See [LICENSE](LICENSE). What changed: the Cursor worker fields and model rule are replaced by the Claude Code and T3 Code tools under Limits; the 3-worker cap, the writer checkouts, the brief lines, the saved report, the read-only tree check, the full-change diff with its name check, waves of 3, the race-rule definitions, the writer's own-checkout check and the `BLOCKED` gap rule are added; the parts under "Left out from upstream" are removed. The four phases and the evidence rules are upstream's.

Hand-run only: `disable-model-invocation: true` stops the model from starting it on its own.

## Start

Track the four phases before launching anything, with a todo tool if the session has one (never a tool that writes to an outside service).

1. Frame
2. Fan out
3. Aggregate
4. Report

## Limits

- **At most 3 workers at a time.** With more slices than that, run them in waves of up to 3 (Phase B).
- **Read-only workers** are `Agent` calls with `subagent_type: "Explore"` and `run_in_background: false`. They read the checkout you are in, not the pinned commit, so launch them only when `git rev-parse HEAD` prints the pinned SHA and `git status --porcelain -- ':(top)' ':(top,exclude).claude/worktrees'` prints nothing (`:(top)` keeps the whole tree in scope from any directory) (outside T3 Code, an `Agent` writer's checkout can sit under `.claude/worktrees/` inside this one, which the tracked `.gitignore` does not ignore); otherwise give each slice to a writer, whose own checkout starts at the brief's commit (Phase B). Launch them all in one message, so they run together and you wait for every result. Some Claude Code versions give Explore a shell, so each read-only brief also says `Do not edit files.`, and afterward you run both checks again: if either output changed, count every read-only result from that launch as a miss (Phase C, rule 1). The checks see tracked and untracked files only, so a read-only brief cites tracked files only (`git ls-files`): ignored files such as build output and `node_modules` need not match the pinned commit. A change made and undone between the two checks goes unseen.
- **Writers.** A worker that writes files or runs commands (tests, builds, measurements) is a writer, and each writer gets its own checkout: T3 Code `delegate_task` with `isolation: "worktree"`, after one `orchestrator_capabilities` call per thread; outside T3 Code, the `Agent` tool's `isolation: "worktree"`. Two writers never share a checkout.
- **Models.** Opus for review, planning and build workers, and for any money, security, privacy or founder-locked slice (`gogocash-founder-decisions`: Opus plans and reviews; `gogocash-card-delivery`: builds run on Opus). A smaller model for mechanical work, such as collecting or counting. Pass the model explicitly: `model` on the `Agent` call, or `target.model` on `delegate_task`.
- **Where to run it.** Workers started in a session draw on that session's Claude login and its usage window. A swarm of more than one wave, or one with build workers, runs from a session on a login kept for worker agents, not from the login of a session that coordinates other work.

## Phase A: Frame

1. State the done predicate and the report the swarm must return.
2. Choose the shape: split the job into slices, race up to 3 workers on one brief, or mix both. For a race or a mix, declare the race rule before spawning: `first pass` (the first arm whose result passes is the race's result; drain the others and record them), `rank all` (every arm reports, and the report ranks them against the done predicate) or `best-of` (every arm reports, and the best passing arm is the race's result).
3. Pin the commit. Resolve each ref to a full SHA with `git rev-parse <ref>`, and name that SHA in every brief. For a measurement, also fix the method: the sample count, what one sample is, and the order.
4. Make a run folder outside every checkout, such as the session scratchpad, with one subfolder per worker. An Explore worker returns its result in its last message: save that to its subfolder yourself.

## Phase B: Fan out

Spawn each wave of up to 3 workers in one message, with the tools under Limits; with more slices, start the next wave when every worker of the last one has reported. A `delegate_task` worker runs in the background: follow its `next` and do not poll it. If a worker drops out, carry on with the others and record the dropout; it counts as a miss under Phase C, rule 1.

Every brief stands alone; the worker sees nothing else. It holds:

- the goal and the done predicate;
- the exact slice, or the race arm;
- the full commit SHA, and for a measurement the method;
- how to verify;
- the worker's subfolder of the run folder;
- the result format: the first line is `PASS`, `ISSUES` or `BLOCKED`; the second names the commit and the method; then the evidence (`file:line`, a command with its output, or a path in the run folder).

A writer's brief names your checkout's path, and the writer first runs `git rev-parse --show-toplevel`: if that prints your path, it is not in a checkout of its own, and it stops with `BLOCKED` before any other command. A writer's new checkout may not start at the brief's commit (T3 Code's starts at the parent's commit and leaves out uncommitted edits), so its brief tells it to run `git checkout --detach <full-sha>` first, and then `npm ci` before any other command when the checkout has no `node_modules` or the detach changed `package-lock.json` (`git diff --quiet 'HEAD@{1}' HEAD -- package-lock.json` exits 1). A writer that changes code saves its whole change against that commit, new and deleted files included, to its subfolder. First it runs `git add -A`, then counts the names its change adds that look like a secret (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `credentials*`, `service-account*`; a rename counts as added) with a command that prints only the count and exits 0 only when it is 0 (grep exits 1 when it counts 0, hence `|| true`): `n=$(git -c core.quotePath=false diff --cached --name-only --no-renames --diff-filter=A <full-sha> | grep -ciE '(^|/)(\.env|id_rsa|credentials|service-account)[^/]*$|\.(pem|key)$' || true); echo "$n"; test "$n" -eq 0`. A count above 0 stops it with `BLOCKED: secret-shaped name`, naming no file. An edit to a tracked file, such as an example env file, is not counted; the slice check below still covers it. Then it runs `git diff --cached --name-status <full-sha>`: if a name lies outside its slice, it stops with `BLOCKED`; otherwise it puts that list in its result and runs `git diff --cached --binary <full-sha> > <subfolder>/change.diff`. That file, not a commit, is its result. Check the name list against the slice before you apply any change.

Every brief also carries these lines, word for word:

```text
Write only inside your run folder and your own checkout.
Do not touch GitHub: no push, no PR, no comment, no label, no review.
No production, deploy or spend actions, and no writes to any outside service.
Do not read, list or print secrets or env files, names included.
If you can prove a defect, report ISSUES and list every issue you can prove, not only the first.
```

A read-only brief swaps the first line for `Do not edit files.`

## Phase C: Aggregate

Read every result, then apply the evidence rules:

1. A result that does not name the commit and method its brief names is dropped, and that worker is respawned once with the same brief, or as a writer (Phase B) when the read-only launch condition no longer holds.
2. After a second miss, record a gap for that slice. A `BLOCKED` result records a gap too, with the worker's reason, except a blocked race arm: it counts as not passing under the race rule, and records a gap only when the race rule then fails.
3. A gap is never a pass. Coverage needs a result for every slice. For a race, apply the rule declared in Frame.
4. A worker that can prove a defect lists every issue it can prove, not only the first.

A result is a claim: open the evidence behind each issue before it goes in the report. Do not paste raw worker output.

## Phase D: Report

Return one report in chat, and save the same text as `report.md` in the run folder:

- one table: `Worker | Slice | Commit | Method | Verdict | Evidence`, where Evidence is a path in the run folder;
- one line per issue;
- the gaps and dropouts;
- the race rule, when one was used;
- each writer checkout the swarm made, by path, to be removed with `git worktree remove --force <path>` once its change is applied or dropped (`--force` discards the checkout's uncommitted change, which `change.diff` keeps);
- the swarm verdict: `PASS` only when every slice has a passing result. A gap (a `BLOCKED` slice included) makes it `INCOMPLETE` and a proven issue makes it `ISSUES`, an issue a losing race arm proves included; name both when both apply.

A swarm opens no PR and posts nothing to GitHub. Acting on the report is a separate step.

## Left out from upstream

- The Claude Code adapter step, and poteto-mode with its `worker.md` and reasoning-level rules; with them, upstream's ready-for-review PRs.
- The Cursor fields: `subagent_type: generalPurpose`, `environment`, `cloud_base_branch`, and the model rule in `~/.cursor/rules/pstack-models.mdc` with its model slugs.
- Background cloud workers (`environment: "cloud"`, `run_in_background: true`).
