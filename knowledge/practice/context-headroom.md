---
type: Directive
title: Context headroom and orchestration
description: Pillars 6 & 7 — preserve 40%+ headroom; fan out subagents when work is independent.
tags: [audience:internal, practice]
timestamp: 2026-07-27T00:00:00Z
---

# Context headroom and orchestration

## Headroom — pillar 6 (Superpower Skills & Max Token Savings)

- Preserve **40%+ context headroom**.
- Never dump massive raw log files or thousand-line sources into context. Use
  surgical line slices and targeted searches (`grep`, scoped reads).
- **Superpower tool execution** — treat tools and subagent skills as
  superpowers. Execute complex multi-step research or code changes with
  targeted tool calls rather than spinning in multi-turn chat loops.
- **Credit & token optimization** — summarise verbose outputs, delegate heavy
  isolation tasks, and keep the active context window lean.

## Orchestration — pillar 7 (Multi-Agent Parallel Execution)

For large multi-workspace or monorepo tasks, split into parallel subagents —
e.g. an `apps/api` (backend) agent, an `apps/app` (customer) agent, an
`apps/admin` (internal-tools) agent — to keep each context clean and accelerate
delivery. This is a **standing authorization**; no need to ask per task.
Which model each subagent runs on follows [model-routing](./model-routing.md).

## When fan-out is the wrong call

Subagents save wall-clock when work is **independent**. When several agents
would each re-read the same large source document, fan-out costs *more* tokens
than doing it inline. Pillar 7 is a tool, not a quota — the goal is credit
efficiency, and sometimes that means staying solo.
