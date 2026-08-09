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
| `apps/admin` | `^7.0.2` |

Every workspace is now on typescript@7. The root still carries a deliberate
alias pair — see below.

> **Correction, 2026-07-26 / updated 2026-07-27.** Not every workspace is on
> typescript@7 — admin stays on 5.9.x. Learn CMS (`apps/cms`) was retired.
>
> **Superseded, 2026-08-08.** Admin is now on `^7.0.2` too. The blocker was
> never `@typescript-eslint`: those packages are hoisted at the REPO ROOT only,
> so the parser resolves `typescript` through the root alias (TS 6) and never
> through the workspace. The real blocker was Next.js 16.2.x probing
> `typescript/lib/typescript.js`, which the native Go port does not ship, so
> `next build` reported "TypeScript not installed". Next 16.2.12 ships
> `experimental.useTypeScriptCli`, which runs the project-local `tsc` instead —
> set in `apps/admin/next.config.ts`. The flag and the version are COUPLED, and
> `apps/admin/src/lib/next-typescript-compat.test.ts` fails if either drifts:
> TS 7 without the flag is the broken build the old pin existed to prevent.
>
> Admin therefore keeps its ESLint config. oxlint 1.75.0 does not implement
> `react-hooks/purity`, `/refs`, `/set-state-in-effect` or
> `/static-components`, so removing it would lose four working checks for no
> gain.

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
