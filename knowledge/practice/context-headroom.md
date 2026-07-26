---
type: Directive
title: Context headroom and orchestration
description: Preserve 40%+ headroom. Fan out to subagents when work is genuinely independent.
tags: [audience:internal, practice]
timestamp: 2026-07-26T00:00:00Z
---

# Context headroom and orchestration

## Headroom (pillar 6)

- Preserve **40%+ context headroom**.
- Never dump raw log files or thousand-line sources into context. Use surgical
  line slices and `grep`.
- Execute complex research in one or two targeted tool calls, not multi-turn
  chat loops.
- Summarise verbose output rather than pasting it.

## Orchestration (pillar 7)

For large multi-workspace tasks, split into parallel subagents — an `apps/api`
agent, an `apps/admin` agent, an `apps/app` agent — to keep each context clean.
This is a **standing authorization**; no need to ask per task.

## When fan-out is the wrong call

Subagents save wall-clock when work is **independent**. When several agents
would each re-read the same large source document, fan-out costs *more* tokens
than doing it inline. Pillar 7 is a tool, not a quota — the goal is credit
efficiency, and sometimes that means staying solo.
