---
type: Policy
title: Security baseline
description: Pillar 1 — zero-trust input, zero secret leaks, auditable money operations.
tags: [audience:internal, practice, security, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Security baseline

## Zero-trust input

Validate and sanitize every DTO and payload at the API boundary **before** it
touches the database. Schema validation at the seam, not defensive checks
scattered downstream.

## Zero secret leaks

- Never hardcode API keys or credentials in client bundles or git commits.
- Validate required environment variables **at application startup**, so a
  missing secret fails loudly on boot rather than silently at first use.
- `EXPO_PUBLIC_*` is inlined into the client bundle at build time — nothing
  secret may ever carry that prefix.

Enforced by `.githooks/pre-commit` running gitleaks. That hook is
**the only automated secret scan** — see
[deploy-lanes](../delivery/deploy-lanes.md).

## Compliance

Data privacy standards are non-negotiable — **PDPA**, **GDPR**, and applicable
regional regimes (e.g. CCPA where relevant). Sensitive financial and withdrawal
operations need **immutable audit trails**.

`POST /pdpa/consent` persists an append-only `PdpaConsent` document, and the
banner only marks itself dismissed after the server confirms the write. Data
export goes through the session-bound `POST /pdpa/data-export`, never a fake
success toast. Details in [data-rights](../compliance/data-rights.md).

## Related

[guard-ordering](../identity/guard-ordering.md) — auth before rate limiting, so
anonymous traffic never reaches the affiliate provider.
