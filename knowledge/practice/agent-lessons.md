---
type: Directive
title: Agent lessons loop
description: Every agent reads docs/agents/LESSONS.md before work and adds a reusable lesson in the same PR.
tags: [audience:internal, practice]
timestamp: 2026-10-31T00:00:00Z
---

# Agent lessons loop

Shared AI learning loop (founder-approved 31 Oct 2026). Docs/process only —
no product runtime.

## Before work

Skim [docs/agents/LESSONS.md](../../docs/agents/LESSONS.md) for the area you
are about to touch (`admin`, `api`, `app`, `money`, `CI`, `testing`). Prefer
the linked skill or knowledge concept over inventing a parallel rule.

Also load from [AGENTS.md](../../AGENTS.md) / [CLAUDE.md](../../CLAUDE.md)
(generated from this tree).

## When you learn something reusable

Add one short entry in `docs/agents/LESSONS.md` **in the same PR** that taught
it. Required fields: date, Lesson, Why, Source (cite a PR `#NNNN`). Keep it
short; link existing docs instead of copying them.

If nothing durable was learned, say so in the PR template **Lessons learned**
section (`none`).

## Format check (warn-only)

```
npm run check:lessons          # default --warn-only, exit 0
npm run check:lessons:strict   # local / agent self-check, exit 1 on issues
npm run test:lessons           # unit contract for the checker
```

This is **not** part of the Depot `ci-gate` or `.githooks/pre-push`. Format
drift warns agents; it must not block merges.

## Non-goals

- Do not treat LESSONS as a second knowledge tree — durable domain truth stays
  in `knowledge/`.
- Do not dump session transcripts or secrets.
- Do not use lessons to reopen founder-locked money paths (`withdraw/*`,
  rewards/referral, auto-pick) without an explicit gate.
