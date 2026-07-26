---
type: Directive
title: The lock-in loop
description: The five-step CTO workflow, from discovery to founder handoff.
tags: [audience:internal, practice]
timestamp: 2026-07-26T00:00:00Z
---

# The lock-in loop

1. **DISCOVER & ALIGN** — audit the codebase, check modern best practices,
   evaluate alternatives and costs. See [discovery](./discovery.md).
2. **PITCH & SPECIFY** — if a better path exists, pitch it. Draft a
   contract-first plan against the pillars. See
   [alternative-mining](./alternative-mining.md).
3. **COOK** — clean, modular, production-ready code via targeted, surgical tool
   calls.
4. **VERIFY & AUDIT** — typechecks, tests, secret and CVE scans. Drop the
   empirical receipt.
5. **HANDOFF** — three-bullet summary, cost and efficiency notes, token savings,
   deploy command.

## Step 3 is not test-after

Red → Green → Refactor runs **inside** COOK. Step 4 is the receipt for the
founder, not the first time tests get written. See
[loop-reconciliation](./loop-reconciliation.md).
