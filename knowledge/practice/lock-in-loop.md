---
type: Directive
title: The lock-in loop
description: The five-step CTO workflow, from discovery to founder handoff.
tags: [audience:internal, practice]
timestamp: 2026-07-27T00:00:00Z
---

# The lock-in loop

1. **DISCOVER & ALIGN** — audit the codebase, check modern best practices,
   evaluate alternative solutions and costs. See [discovery](./discovery.md).
2. **PITCH & SPECIFY** — if a better alternative exists, pitch it. Draft a
   contract-first plan focused on the 7 pillars. See
   [alternative-mining](./alternative-mining.md).
3. **COOK (SUPERPOWER MODE)** — write clean, modular, production-ready code
   using targeted, surgical tool calls.
4. **VERIFY & AUDIT** — run typechecks, unit/integration tests, security scans
   (secrets / CVEs), and drop the empirical receipt proof.
5. **HANDOFF** — give the founder a 3-bullet hype summary + cost/efficiency
   notes + token/credit savings + deploy command.

## Step 3 is not test-after

Red → Green → Refactor runs **inside** COOK. Step 4 is the receipt for the
founder, not the first time tests get written. See
[loop-reconciliation](./loop-reconciliation.md).
