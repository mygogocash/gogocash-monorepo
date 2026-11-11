---
type: Directive
title: Model routing across AI tools
description: Which AI tool and model does which work — Claude Code leads, Antigravity does bulk work, Cursor Auto is the fallback, Fable is a rare advisor.
tags: [audience:internal, practice]
timestamp: 2026-11-10T00:00:00Z
---

# Model routing across AI tools

The founder runs three AI tools with different billing. Route each task to the
cheapest model that can do it well, and keep the strongest models for judgment.
This refines [context-headroom](./context-headroom.md) pillar 7: fan-out also
picks the model, not only the number of agents.

## The tools

| Tool | Models | Billing | Role |
| --- | --- | --- | --- |
| Claude Code | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 | Subscription with a rolling 5-hour usage limit | Lead agent for complex and money-path work |
| Antigravity | Gemini 4 Argon (High), Gemini 3.8 Flash (High), Claude Opus 5.5 (Low/Medium) | Low credit use | Bulk work and second-opinion reviews |
| Cursor | Auto, Composer, plus premium models | Credits per use; Auto is cheapest | Fallback lead agent, quick edits |

In T3 Code these are the `claudeAgent`, `antigravity` and `cursor` provider
instances for `delegate_task`.

## Who does what

| Work | Route to |
| --- | --- |
| Planning, decisions, ledger/points/withdraw/payout code, production, secrets, commits, merges, promotes | Lead agent (Claude Code Opus 5.5; Cursor Auto when Claude Code is at its limit) |
| Code search, log reading, CI failure triage, summaries, mapping code paths | Antigravity `gemini-3.8-flash-high` |
| Fresh pre-merge reviews, test writing, bounded 1–3 file builds from a clear brief | Antigravity `gemini-4-argon-high` |
| Second review on money-path or PDPA PRs | Antigravity `claude-opus-5-5-medium` |
| One bounded, high-stakes question (money correctness, root cause after other models failed, migration plan, architecture call) | Claude Fable 5.2 as an advisor, on Claude Code; at most about once a day |
| One-line fixes and single lookups | Whichever agent is already running |

Fable 5.2 is the scarcest resource. Use it as an advisor with a short brief
that carries only verified facts and the relevant files. A full Fable lead
session needs founder approval.

## Delegation rules

1. **Self-contained briefs.** A delegated agent has no conversation history.
   State files, scope, non-goals and the exact output shape, in under 300 words.
2. **Read-only by default.** Reviews and research never edit. Building agents
   use `isolation: 'worktree'`; no two writers on the same files.
3. **Verify before relying.** The lead agent re-checks key claims against the
   code and re-runs the tests. A delegated PASS is never a receipt on its own;
   line numbers from delegated reports are often off.
4. **Helpers never act.** No commit, push, merge, deploy, production data
   access or secret handling by a delegated agent.
5. **Cheap first, expensive last.** Map with Flash, then hand the verified map
   to the stronger model, so the expensive context stays small.
6. **Hand off before the limit.** When Claude Code nears its 5-hour limit, the
   lead writes a short handoff note (objective, decisions, branch, open
   questions) so Cursor Auto resumes without replaying the whole thread.

## When not to delegate

A task smaller than its brief: a lookup, a one-line fix, a question the lead
already has the context for. Writing and checking the brief would cost more
than doing it.
