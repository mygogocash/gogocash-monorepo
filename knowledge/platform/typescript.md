---
type: Policy
title: TypeScript 7
description: This repo runs TypeScript 7. Tools built on typescript-estree crash against it.
tags: [audience:internal, platform]
timestamp: 2026-07-26T00:00:00Z
---

# TypeScript 7

TypeScript versions are **split across the monorepo**:

| Workspace | Version |
| --- | --- |
| `apps/api` | `^7.0.2` |
| `apps/app` | `^7.0.2` |
| `apps/admin` | `~5.9.3` |
| `apps/cms` | `^5.8.3` |

Check the workspace before assuming a language feature or tool is available.

> **Correction, 2026-07-26.** This originally said "the monorepo is on
> typescript@7" — true for two of four apps.

## Consequence

Analysis tools built on `typescript-estree` — `madge` and similar dependency
graphers — **crash** against it. Reach for dependency-free graph checks instead
of assuming a familiar tool will run.

Verify a tool's TypeScript support before adding it, rather than debugging a
crash that is really a version mismatch.

## Build vs typecheck

`npm run build` uses **swc, which transpiles without typechecking** — a file
with a dead import compiles cleanly. Only `tsc` catches it.

This is why `.githooks/pre-push` runs `tsc --noEmit` separately even though the
build passes, and it is not theoretical: commit `cfe33e63` merged a dead import
and left `main` red on tsc, lint, and knip with nobody noticing.

## Related

[deploy-lanes](../delivery/deploy-lanes.md)
