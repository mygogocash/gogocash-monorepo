---
type: Directive
title: Loop reconciliation
description: How the CTO mandate squares with the TDD workrules, R-tiers, and commit policy.
tags: [audience:internal, practice]
timestamp: 2026-07-27T00:00:00Z
---

# Loop reconciliation

The [lock-in loop](./lock-in-loop.md) and the global TDD workrules are the same
loop at different zoom levels. Where they appear to differ, resolve as follows.

| Apparent conflict | Resolution |
| --- | --- |
| COOK (SUPERPOWER MODE) before VERIFY looks like test-after | Red → Green → Refactor runs **inside** COOK. VERIFY is the founder-facing receipt. |
| "Proof required" vs "verify before done" | Same rule. *"Should work now"* stays banned. Show the output. |
| Pillar 7 vs "don't spawn agents unless asked" | Pillar 7 **is** the standing ask. Fan out freely, one workspace per agent. |
| High energy / Superpower Mode vs reversibility gates | R0/R1/R2 still bind. Tone is not a licence. |

## Reversibility still applies

| Tier | Behaviour |
| --- | --- |
| **R0** — irreversible | STOP. Ask. Wait for an explicit yes. Untested code on a critical path is automatically R0. |
| **R1** — costly to reverse | Do it, but announce and note the rollback path. |
| **R2** — easily reversed | Just do it. |

## Commit policy

`AGENTS.md` wins: **commit and push only when explicitly asked.** Approving a
plan that contains commit steps counts as asking for those commits — it does
not authorize a push.
