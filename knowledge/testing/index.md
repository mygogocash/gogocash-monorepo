---
type: Index
title: Testing
description: The E2E harness, the manual local stack, and the dormant CodeQL setup.
tags: [audience:internal, testing]
timestamp: 2026-07-26T00:00:00Z
---

# Testing

How to run this system against itself.

**There is no CI.** The gates that remain are git hooks — see
[deploy-lanes](../delivery/deploy-lanes.md). Everything here runs on your
machine or not at all.

## Concepts

- [e2e-harness](./e2e-harness.md) — the containerised cross-app suite
- [local-stack](./local-stack.md) — running the four apps by hand
- [codeql](./codeql.md) — dormant since the Actions retirement, kept for restore
