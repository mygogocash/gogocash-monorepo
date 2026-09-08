---
name: gogocash-issue-style
description: >
  File and triage GitHub issues in mygogocash/gogocash-monorepo in the house
  style. Use when creating, labeling, or working through issues/tickets for this
  repo — the gh command, the label taxonomy, the issue body shape, and the
  newest-first working order.
---

# GitHub issue house style — mygogocash/gogocash-monorepo

**GitHub is the only live tracker.** Do not create Linear issues. Linear Free
is over the 250-issue cap; the workspace is a frozen archive
(`docs/linear-archive/2026-09-08/`). Canonical rule:
[knowledge/practice/issue-tracker.md](../../../knowledge/practice/issue-tracker.md).

Issues go to `mygogocash/gogocash-monorepo` (`gh` authed as `ladykirsah`). There
are **no issue templates** in `.github/` — the body shape below is convention,
not enforced by anything.

## Filing

```bash
gh issue create --title "..." --body "..." --label "bug" --label "mobile"
```

Screenshots can't be attached via CLI — tell the user to drag them into the issue
afterward.

**Body shape** for issues raised from your own findings:
- `## What` — observed behaviour, with concrete numbers/tables where measurable
- `## Why it matters` — the consequence, quoting the doc/contract it breaks
- `## Where to look` — suspected area, labelled `unverified` when it is
- `## Pre-existing` — whether a recent PR introduced it
- `## Related` — cross-linked issue numbers, one line each

For bugs the **user** reports, file straight from their words — no code
investigation, no "Where to look" section. (That is the standing issue-filing-only
rule.)

## Label taxonomy (~45 labels)

- **Type:** `bug`, `enhancement`, `documentation`, `question`, `tech-debt`,
  `security`, `dependencies`, `migration`, `performance`, `hardening`, `epic`
- **Priority:** `p0` (critical), `p1`, `p2`
- **Area:** `mobile`, `admin`, `api`, `database`, `devops`, `ci-cd`, `monitoring`,
  `backups`, `railway`, `sentry`, `e2e`, `codeql`, `ux`, `customer`,
  `gogocompare`, `eas-build`, `javascript`
- **Who solves it:** `solve: claude` (repo/gh only), `solve: both` (Claude codes,
  human does an external step), `solve: human` (needs dashboard/credentials/live QA)
- **Roadmap:** `phase-1` … `phase-4`
- **Workflow/state:** `automerge`, `awaiting-founder-proof`
- **GitHub defaults** (present, rarely used): `good first issue`, `help wanted`,
  `duplicate`, `invalid`, `wontfix`

The `solve:` labels are the key triage signal — they say whether a ticket can be
closed without the user touching a dashboard.

## Working the backlog

Work tickets **newest → oldest**, one at a time. Fetch with
`gh issue list --state open`. Explain each to the (non-technical) owner in plain
language as **Problem / Solution / Suggestion** — short, no file paths or code
identifiers unless asked — and wait for their call before doing any code work.
