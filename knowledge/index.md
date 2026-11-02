---
type: Index
title: GoGoCash knowledge base
description: OKF v0.1 knowledge tree for GoGoCash product and engineering agents.
tags: [audience:public, okf]
timestamp: 2026-07-28T00:00:00Z
---

# GoGoCash knowledge base

Open Knowledge Format v0.1. The file path is a concept's identity.

## Type vocabulary

OKF v0.1 registers no types, so these are local convention and are declared
here so the tree is self-describing to a foreign agent.

| `type` | Meaning |
| --- | --- |
| `Index` | Navigation entry point for a directory |
| `Entity` | A thing with identity and fields (an Offer, a Merchant) |
| `Policy` | A rule the **system** must obey |
| `Directive` | A rule governing how an **agent** works |
| `Flow` | An ordered sequence across systems |
| `Environment` | A deployment target and its addresses |
| `Surface` | A UI area and who owns it |
| `Runbook` | A procedure, usually linking into `docs/` |

## Audience

Every concept carries exactly one `audience:` tag. `audience:public` means a
third-party agent may read it. Everything else is `audience:internal`.
**Default is internal.**

## Domains

- [cashback](./cashback/index.md) — offers, rates, first-shop path, homepage CTA, order-ID claim backstop, Asia affiliate inventory, commission parsing, offer Max cap
- [gototrack](./gototrack/index.md) — merchants, detection, activation
- [ledger](./ledger/index.md) — postback to wallet, conversion net (fee + Max cap)
- [delivery](./delivery/index.md) — environments and deploy lanes
- [surfaces](./surfaces/index.md) — UI ownership
- [identity](./identity/index.md) — auth and tokens
- [admin](./admin/index.md) — admin conventions, Fee Structure, mock-mode trap
- [content](./content/index.md) — media, banners, curated rails (Learn CMS retired)
- [rewards](./rewards/index.md) — quests, task engine, missing-quest-reward CS SOP, membership tiers, rewarded-ad SSV mint
- [compliance](./compliance/index.md) — PDPA consent, OS system consent, and data rights
- [testing](./testing/index.md) — E2E harness, local stack, CodeQL
- [platform](./platform/index.md) — Mongo ops, workspaces, toolchain, PostHog + GA4 telemetry
- [practice](./practice/index.md) — how agents work here (the CTO mandate)
- [product](./product/index.md) — GoGoSpend and other non-cashback customer products
- [quality](./quality/index.md) — daily merged-PR sample loop and money lint ratchet

## Change history

See [log.md](./log.md).
