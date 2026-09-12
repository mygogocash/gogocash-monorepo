---
type: Index
title: Compliance
description: PDPA consent, OS system consent, data export, My Rating Score, fail-open flag leaks, ApexCharts licensing, and Phase 1 channel PDPA gates.
tags: [audience:internal, compliance]
timestamp: 2026-09-12T00:00:00Z
---

# Compliance

PDPA and GDPR obligations as they are actually implemented, plus the mobile OS
permission matrix (system consent).

Claims here are verified against code as of **2026-09-12**. Compliance facts go
stale quietly — re-check before relying on one for a filing or an audit.

The standard is in [security-baseline](../practice/security-baseline.md); this
domain records the mechanics and the gaps.

## Concepts

- [apexcharts-licensing](./apexcharts-licensing.md) — $2M USD gross revenue ceiling, ARR monitor, TanStack migration
- [pdpa-consent](./pdpa-consent.md) — the banner, where dismissal is stored, when it returns
- [system-consent](./system-consent.md) — OS permission matrix (JIT primer + Open Settings); distinct from PDPA
- [data-rights](./data-rights.md) — export requests and the consent audit trail
- [my-rating-score](./my-rating-score.md) — loyalty rating (not credit), GET /user/rating
- [fail-open-feature-flags](./fail-open-feature-flags.md) — unset EXPO_PUBLIC_* = enabled leak class
- [gototrack-detection-data](./gototrack-detection-data.md) — merchant-only upload, unmatched rows keep no observation fields, 90-day TTL
- [phase-1-channels](./phase-1-channels.md) — LINE OA HITL is CS-only; promo OUT until Krit PDPA pack; Telegram posting gated
