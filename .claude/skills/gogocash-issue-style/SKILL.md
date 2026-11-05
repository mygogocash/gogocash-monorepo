---
name: gogocash-issue-style
description: >
  File and triage GitHub issues in mygogocash/gogocash-monorepo in the house
  style. Use when creating, labeling, or working through issues/tickets for this
  repo, or when putting a plan in the GitHub backlog — the gh command, the label
  taxonomy, the issue body shape, and the newest-first working order.
---

# GitHub issue house style — mygogocash/gogocash-monorepo

**GitHub is the only live tracker.** Do not create Linear issues. Linear Free
is over the 250-issue cap; the workspace is a frozen archive
(`docs/linear-archive/2026-09-08/`). Canonical rule:
[knowledge/practice/issue-tracker.md](../../../knowledge/practice/issue-tracker.md).

Issues go to `mygogocash/gogocash-monorepo`. File as **KunanonJ**: the active `gh`
account flips back to `kunanon-ui`, which cannot see the repo, so pin each call
with `GH_TOKEN="$(gh auth token --user KunanonJ)" gh …`. Markdown
templates in `.github/ISSUE_TEMPLATE/` seed both classification dimensions with
`needs-triage`; humans/agents apply evidenced labels during triage. Blank issues
and CLI filing still need the same classification step.

## Filing

```bash
gh issue create --repo mygogocash/gogocash-monorepo --title "..." \
  --body-file /tmp/issue.md --label "bug" --label "mobile" \
  --label "source: needs-triage" --label "area: app"
```

Screenshots can't be attached via CLI — tell the user to drag them into the issue
afterward.

**Body shape** for issues raised from your own findings:

- `## What` — observed behaviour, with concrete numbers/tables where measurable
- `## Why it matters` — the consequence, quoting the doc/contract it breaks
- `## Where to look` — suspected area, labelled `unverified` when it is
- `## Pre-existing` — whether a recent PR introduced it
- `## Related` — cross-linked issue numbers, one line each

Ready cards (`.github/ISSUE_TEMPLATE/work-item.md`) also include **Decision
needed (founder)?**, **Design source (link + exported spec text)**, and
**Protected path? (withdraw / rewards / referral / auto-pick / prod-env-DB)**.
Answering the protected-path question does not relax those gates.

Add `## Classification`: source and evidence reference, primary area and its
reason, secondary areas. Keep references redacted; no customer identifiers,
IPs, contact details or sensitive screenshots in classification artifacts.

For bugs the **user** reports, file straight from their words — no code
investigation, no "Where to look" section. (That is the standing issue-filing-only
rule.)

**Body shape for a plan put in the backlog** ("put the plan in github backlog",
"so we can continue on another machine"). The reader has only the ticket and
`main`, so commit and push the plan doc first. Use one ticket per plan unless
the founder asks for one per task.

```markdown
## Goal
<one or two sentences: the outcome for the member/operator>

## Plan
`docs/superpowers/plans/<file>.md` on main (<short-sha>). Status: <n of m tasks done, PRs #…>

## Action plan
### 1. <task title> — <done in #PR | next | todo>
<what to build, where>
**Acceptance criteria**
- [ ] <observable, checkable outcome: behaviour, test, or command result>
- [ ] <…>

### 2. <task title> — todo
…

## Resume here
<the next task, open decisions, gotchas found so far>
```

**Every task gets its own acceptance criteria.** The founder has had to ask for
them four times. A checkbox list of task titles alone is not an action plan.
Label `source: planned-work`, plus the area that owns the main criterion.

## Label taxonomy

Every issue gets **exactly one source** and **exactly one primary area**. Full
boundaries, mappings and safe backfill commands:
[docs/issue-classification.md](../../../docs/issue-classification.md).

- **Source:** `source: customer-report`, `source: internal-finding` (QA/review/audit),
  `source: monitoring-alert`, `source: planned-work`, `source: needs-triage`.
  Classify the initiating report/request from evidence, never from topic,
  author, `bug` or `customer`. Planned internal feature/QA work is planned-work.
- **Primary area:** `area: backend`, `area: app`, `area: admin`,
  `area: partner-network`, `area: infra`, `area: design`, `area: operations`,
  `area: needs-triage`. Pick the area owning the main acceptance criterion;
  competing unverified causes remain needs-triage. Keep legacy labels and
  secondary-area notes for supporting work; never add a second `area:` label.

Preserve the independent labels below. Do not rename/delete legacy labels or
change organisation issue types/settings for this convention.

- **Type:** `bug`, `enhancement`, `documentation`, `question`, `tech-debt`,
  `security`, `dependencies`, `migration`, `performance`, `hardening`, `epic`
- **Priority:** `p0` (critical), `p1`, `p2`
- **Legacy area/context:** `mobile`, `admin`, `api`, `database`, `devops`, `ci-cd`, `monitoring`,
  `backups`, `railway`, `sentry`, `e2e`, `codeql`, `ux`, `customer`,
  `gogocompare`, `eas-build`, `javascript`
- **Product/context:** `cashback`, `gototrack`, `gogopass`, `gogospend`, `ledger`,
  `identity`, `solana`, `store-launch`, `compliance`, `pdpa`, `legal`, `grants`,
  `marketing`, plus other existing labels. `customer` means customer-facing
  app/web, not reported-by-customer.
- **Who solves it:** `solve: claude` (repo/gh only), `solve: both` (Claude codes,
  human does an external step), `solve: human` (needs dashboard/credentials/live QA)
- **Roadmap:** `phase-1` … `phase-4`
- **Workflow/state:** `automerge`, `awaiting-founder-proof`, `waiting: promote`
  - `waiting: promote`: the next step can only happen after the next
    production promote (for example, a script production does not have yet).
    Pair it with the project 17 Status **Waiting on promote**, and leave a
    "Resume here" comment naming the check that proves the promote happened
    (`git merge-base --is-ancestor <sha> origin/production`) and the steps
    after it. Once the check passes, remove the label and move the card on.
- **Claim lock:** `claimed:<agent-or-session>` — one per card. Add it before
  starting work; remove it when the PR merges or the claim is abandoned.
  Convention: [docs/agents/claim-lock.md](../../../docs/agents/claim-lock.md).
  Do not remove another session's claim.
- **GitHub defaults** (present, rarely used): `good first issue`, `help wanted`,
  `duplicate`, `invalid`, `wontfix`

The `solve:` labels are the key triage signal — they say whether a ticket can be
closed without the user touching a dashboard.

## Working the backlog

Work tickets **newest → oldest**, one at a time. Fetch with
`gh issue list --state open`. Explain each to the (non-technical) owner in plain
language as **Problem / Solution / Suggestion** — short, no file paths or code
identifiers unless asked — and wait for their call before doing any code work.
When the founder says "solve" (one ticket or a sweep), that is the call: follow
`gogocash-solve-issue`, which also posts the status update and closes the ticket.
