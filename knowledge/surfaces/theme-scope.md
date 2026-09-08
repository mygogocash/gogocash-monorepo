---
type: Policy
title: Theme scope
description: Dark mode is customer-app only. Admin stays single-theme. Control outlines vs decorative hairlines.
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

## Control outlines vs decorative hairlines

Customer-app `colors.border` and `colors.borderStrong` are decorative — card
frames, list dividers, text-labelled chips. They measure ~1.25:1 on the card
and are not required to hit WCAG 1.4.11.

`colors.controlLine` is the resting outline of a control whose edge is the
thing that identifies it (text fields, search shells, dropdowns, checkbox and
radio rings). It must clear 3:1 on `card`, `field`, and `fieldMuted`.

`colors.panelLine` is only the four GoGoSpend add-panel controls on the wash.
Do not reuse it on flat cards, and do not lift `border` app-wide to "fix"
fields. GitHub #2524 Option 3.

## Monochrome icons

Monochrome social icons (X, Apple) need **theme-aware fills** in dark mode.
Hardcoded black disappears against a dark surface.

## Motion

See [latency-budget](../practice/latency-budget.md) — it owns the 120Hz target
and the compositor-property rules. Implementation lives in
`apps/app/src/theme/motion.ts`.

## Related

[account-page-shell](./account-page-shell.md)
