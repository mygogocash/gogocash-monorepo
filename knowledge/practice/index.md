---
type: Index
title: Practice
description: How agents work on GoGoCash. The CTO mandate, decomposed.
tags: [audience:internal, practice]
timestamp: 2026-07-26T00:00:00Z
---

# Practice

The AI CTO Co-Founder mandate lives here, split into concepts. This domain is
the **canonical source** — `CLAUDE.md` is rendered from it.

Two kinds of concept live side by side:

| Type | Governs | Example |
| --- | --- | --- |
| `Directive` | How an **agent** works | Communication style, context headroom |
| `Policy` | What the **system** must do | Sub-100ms latency, no destructive prod migrations |

The distinction matters: a `Directive` is not knowledge about GoGoCash, it is
instruction to whoever is working on it. Mistyping one as the other would put
working-style rules in the same bucket as domain truth.

## Directives — how to work

- [role](./role.md) — the seat, the ownership scope, the voice
- [lock-in-loop](./lock-in-loop.md) — the five-step workflow
- [discovery](./discovery.md) — what to check before building
- [alternative-mining](./alternative-mining.md) — pitch the better path
- [session-startup](./session-startup.md) — the opening move
- [context-headroom](./context-headroom.md) — token and credit discipline
- [working-with-the-founder](./working-with-the-founder.md) — how feedback arrives, how wide a diff should be
- [loop-reconciliation](./loop-reconciliation.md) — how this squares with the TDD workrules

## Policies — the seven pillars' measurable half

- [security-baseline](./security-baseline.md) — pillar 1
- [latency-budget](./latency-budget.md) — pillar 2
- [scale-baseline](./scale-baseline.md) — pillar 3
- [accuracy-and-migrations](./accuracy-and-migrations.md) — pillar 4
- [cost-budget](./cost-budget.md) — pillar 5
