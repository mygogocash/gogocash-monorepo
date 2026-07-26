---
type: Policy
title: Theme scope
description: Dark mode is customer-app only. Admin stays single-theme.
tags: [audience:internal, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Theme scope

Tri-state theme (**System / Light / Dark**) is **`apps/app` only**.

Do not add tri-state theming to admin as part of mobile work. Do not default to
dark mode automatically — the visual direction is a deliberate choice, not a
default.

## Account sub-page surfaces

Account sub-pages (e.g. Consent Preferences at `/privacy-center`) use a
`colors.card` shell with `colors.fieldMuted` nested cards.

**Not** the mint `#F3FCF9` / `primarySoft` page wash. Match Account Settings.

## Monochrome icons

Monochrome social icons (X, Apple) need **theme-aware fills** in dark mode.
Hardcoded black disappears against a dark surface.

## Motion

See [latency-budget](../practice/latency-budget.md) — it owns the 120Hz target
and the compositor-property rules. Implementation lives in
`apps/app/src/theme/motion.ts`.

## Related

[account-page-shell](./account-page-shell.md)
