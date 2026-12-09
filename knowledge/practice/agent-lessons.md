---
type: Directive
title: Agent lessons loop
description: Strict invariant-only cap on docs/agents/lessons/ (frozen historical archive; default none per PR — encode rules as tests, lints, or knowledge/ concepts instead).
tags: [audience:internal, practice]
timestamp: 2026-12-07T00:00:00Z
---

# Agent lessons loop

Shared AI learning loop (founder-approved 31 Oct 2026). Docs/process only —
no product runtime.

## Before work

Do **not** bulk-skim [docs/agents/lessons/](../../docs/agents/lessons/README.md)
(it holds ~2,700 historical files) or the read-only archive
[docs/agents/LESSONS.md](../../docs/agents/LESSONS.md) before starting work.

1. Read the relevant `knowledge/<domain>/*.md` concept linked in
   [AGENTS.md](../../AGENTS.md) / [CLAUDE.md](../../CLAUDE.md).
2. Run a targeted `rg` or `git grep` against `docs/agents/lessons/` only when
   troubleshooting a specific failure or checking whether a narrow edge case
   was seen before.

## Strict invariant cap (when you learn something reusable)

The default for every PR is **`none`** in the PR template **Lessons learned**
section.

- **Never** bulk-harvest PR review comments, fix rounds, or coordinator inbox
  messages into `docs/agents/lessons/`.
- **Prefer code or canonical docs:** encode a recurring pitfall as a pinning
  test, a lint rule, or an in-place edit to `knowledge/<domain>/*.md`.
- Add one `docs/agents/lessons/<area>/<YYYY-MM-DD>-<slug>.md` file **only** for
  a permanent, repo-wide architectural, security, or money-path invariant that
  cannot yet be enforced by a test or lint rule (expected rate: at most a few
  per month, not per PR). When added, use a `# title` line plus `- Lesson:`,
  `- Why:`, and `- Source:` (cite `#NNNN`), and never append to
  `docs/agents/LESSONS.md`.

## Format check (warn-only)

```
npm run check:lessons          # default --warn-only, exit 0
npm run check:lessons:strict   # local / agent self-check, exit 1 on issues
npm run test:lessons           # unit contract for the checker
```

This is **not** part of the Depot `ci-gate` or `.githooks/pre-push`. Format
drift warns agents; it must not block merges.

## Non-goals

- Do not treat lessons as a second knowledge tree — durable domain truth stays
  in `knowledge/`.
- Do not dump session transcripts or secrets.
- Do not use lessons to reopen founder-locked money paths (`withdraw/*`,
  rewards/referral, auto-pick) without an explicit gate.
