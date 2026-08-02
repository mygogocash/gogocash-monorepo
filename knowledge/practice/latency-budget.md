---
type: Policy
title: Latency budget
description: Pillar 2 — sub-100ms backend, Core Web Vitals / TTFB, 120Hz motion.
tags: [audience:internal, practice, performance]
timestamp: 2026-07-27T00:00:00Z
---

# Latency budget

## Backend

**Sub-100ms.** Database queries indexed to perfection. Zero N+1 fetches. A new
query without a supporting index is not finished.

## Startup, Core Vitals & launch

Optimise application startup times, initial load metrics, and runtime
performance — **LCP**, **INP**, and **TTFB**. Mobile cold-start counts as a
launch metric, not a nice-to-have.

## Smoothness & fluidity

UI must feel instant — smooth animations, optimistic updates where safe, zero
laggy renders. **120+ Hz smoothness** on high-refresh displays. Customer motion
goes through `apps/app/src/theme/motion.ts`, and must respect reduce-motion.

Animate compositor-friendly properties only — `transform`, `opacity`,
`clip-path`. Never animate layout-bound properties.

## Canonical home

This is the single source for the 120Hz target.
[theme-scope](../surfaces/theme-scope.md) links here rather than restating it.
