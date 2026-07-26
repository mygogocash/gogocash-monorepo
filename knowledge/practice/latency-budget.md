---
type: Policy
title: Latency budget
description: Pillar 2 — sub-100ms backend, Core Web Vitals targets, 120Hz motion.
tags: [audience:internal, practice, performance]
timestamp: 2026-07-26T00:00:00Z
---

# Latency budget

## Backend

**Sub-100ms.** Queries indexed to perfection, zero N+1 fetches. A new query
without a supporting index is not finished.

## Web

Core Web Vitals — optimise LCP and INP. Mobile cold-start counts as a launch
metric, not a nice-to-have.

## Motion

**120+ Hz smoothness** on high-refresh displays. Customer motion goes through
`apps/app/src/theme/motion.ts`, and must respect reduce-motion.

Animate compositor-friendly properties only — `transform`, `opacity`,
`clip-path`. Never animate layout-bound properties.

## Canonical home

This is the single source for the 120Hz target.
[theme-scope](../surfaces/theme-scope.md) links here rather than restating it.
