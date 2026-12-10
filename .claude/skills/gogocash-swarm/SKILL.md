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

Adapted from cursor/plugins `harness/pstack/claude-code/skills/swarm/SKILL.md` at commit `86f7cde` (blob `0848ef8`), MIT. See [LICENSE](LICENSE). What changed: the Cursor worker fields and model rule are replaced by the Claude Code and T3 Code tools under Limits; the 3-worker cap, the writer checkouts, the brief lines, the saved report, the read-only tree check, the full-change diff and the `BLOCKED` gap rule are added; the parts under "Left out from upstream" are removed. The four phases and the evidence rules are upstream's.

Hand-run only: `disable-model-invocation: true` stops the model from starting it on its own.

## Start

Open a todo list with one entry per phase before launching anything.

1. Frame
2. Fan out
3. Aggregate
4. Report

## Limits

- **At most 3 workers at a time.**
- **Read-only workers** are `Agent` calls with `subagent_type: "Explore"` and `run_in_background: false`. They read the checkout you are in, not the pinned commit, so launch them only when `git rev-parse HEAD` prints the pinned SHA and `git status --porcelain` prints nothing; otherwise give each slice to a writer, whose own checkout starts at the brief's commit (Phase B). Launch them all in one message, so they run together and you wait for every result. Some Claude Code versions give Explore a shell, so each read-only brief also says `Do not edit files.`, and afterward you run both checks again: if either output changed, count every read-only result from that launch as a miss (Phase C, rule 1).
- **Writers.** A worker that writes files or runs commands (tests, builds, measurements) is a writer, and each writer gets its own checkout: T3 Code `delegate_task` with `isolation: "worktree"`, after one `orchestrator_capabilities` call per thread; outside T3 Code, the `Agent` tool's `isolation: "worktree"`. Two writers never share a checkout.
- **Models.** Opus only for binding reviews and for money, security or privacy checks. Other workers run on a smaller model: set `model` on the `Agent` call, or `target.model` on `delegate_task`.
- **Where to run it.** Run a large swarm from a worker seat, not from the coordinator's login: workers started in a session draw on that session's login and usage window.

## Phase A: Frame

1. State the done predicate and the report the swarm must return.
2. Choose the shape: split the job into slices, race up to 3 workers on one brief, or mix both. For a race or a mix, declare `first pass`, `rank all` or `best-of` before spawning.
3. Pin the commit. Resolve each ref to a full SHA with `git rev-parse <ref>`, and name that SHA in every brief. For a measurement, also fix the method: the sample count, what one sample is, and the order.
4. Make a run folder outside tracked paths, such as the session scratchpad, with one subfolder per worker. An Explore worker returns its result in its last message: save that to its subfolder yourself.

## Phase B: Fan out

Spawn every worker in one message, with the tools under Limits. A `delegate_task` worker runs in the background: follow its `next` and do not poll it. If a worker drops out, carry on with the others and record the dropout.

Every brief stands alone; the worker sees nothing else. It holds:

- the goal and the done predicate;
- the exact slice, or the race arm;
- the full commit SHA, and for a measurement the method;
- how to verify;
- the worker's subfolder of the run folder;
- the result format: the first line is `PASS`, `ISSUES` or `BLOCKED`; the second names the commit and the method; then the evidence (`file:line`, a command with its output, or a path in the run folder).

A writer's new checkout may not start at the brief's commit (T3 Code's starts at the parent's commit and leaves out uncommitted edits), so its brief tells it to run `git checkout --detach <full-sha>` first. A writer that changes code saves its whole change against that commit, new and deleted files included, to its subfolder: `git add -A && git diff --cached --binary <full-sha> > <subfolder>/change.diff`. That file, not a commit, is its result.

Every brief also carries these lines, word for word:

```text
Write only inside your run folder and your own checkout.
Do not touch GitHub: no push, no PR, no comment, no label, no review.
Do not read, list or print secrets or env files, names included.
If you can prove a defect, report ISSUES and list every issue you can prove, not only the first.
```

A read-only brief swaps the first line for `Do not edit files.`

## Phase C: Aggregate

Read every result, then apply the evidence rules:

1. A result that does not name the commit and method its brief names is dropped, and that worker is respawned once with the same brief.
2. After a second miss, record a gap for that slice. A `BLOCKED` result records a gap too, with the worker's reason; a blocked race arm counts as not passing under the race rule.
3. A gap is never a pass. Coverage needs a result for every slice. For a race, apply the rule declared in Frame.
4. A worker that can prove a defect lists every issue it can prove, not only the first.

A result is a claim: open the evidence behind each issue before it goes in the report. Do not paste raw worker output.

## Phase D: Report

Return one report in chat, and save the same text as `report.md` in the run folder:

- one table: `Worker | Slice | Commit | Method | Verdict | Evidence`, where Evidence is a path in the run folder;
- one line per issue;
- the gaps and dropouts;
- the race rule, when one was used;
- the swarm verdict: `PASS` only when every slice has a passing result. A gap (a `BLOCKED` slice included) makes it `INCOMPLETE` and a proven issue makes it `ISSUES`; name both when both apply.

A swarm opens no PR and posts nothing to GitHub. Acting on the report is a separate step.

## Left out from upstream

- The Claude Code adapter step, and poteto-mode with its `worker.md` and reasoning-level rules; with them, upstream's ready-for-review PRs.
- The Cursor fields: `subagent_type: generalPurpose`, `environment`, `cloud_base_branch`, and the model rule in `~/.cursor/rules/pstack-models.mdc` with its model slugs.
- Background cloud workers (`environment: "cloud"`, `run_in_background: true`).
