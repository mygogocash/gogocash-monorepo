---
type: Policy
title: TypeScript 7
description: This repo runs TypeScript 7. Tools built on typescript-estree crash against it, and swc makes every declared DTO field an own property.
tags: [audience:internal, platform]
timestamp: 2026-11-11T00:00:00Z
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
> Admin kept an ESLint config for four React rules that oxlint 1.75.0 did not
> implement: `react-hooks/purity`, `/refs`, `/set-state-in-effect` and
> `/static-components`.
>
> **Superseded, 2026-12-03 (#7420).** oxlint 1.95.0 implements all four, so
> admin no longer runs ESLint or installs `eslint`. `apps/admin/.oxlintrc.json`
> turns them on as `react/*` rules, with `react-hooks/rules-of-hooks`, and
> `apps/admin/src/lib/lintContract.test.ts` proves that each one still fails
> its fixture. `@typescript-eslint/parser` stays: admin's redesign guard
> script and three tests parse TSX with it.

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

## swc makes every declared DTO field an own property

The API build and the jest transform share one swc config (`apps/api/.swcrc`,
and `jest.transform` in `apps/api/package.json`). It compiles a class field with
no initializer to an own property set to `undefined`. The global ValidationPipe
runs with `transform: true`, so a `@Body()`, `@Query()` or `@Param()` DTO that
reaches a service is a class instance on which **every field its class body
declares is an own property, whether or not the client sent it**. A nested
`@Type()` DTO is the same.

These read every declared field as "sent": `'field' in dto`,
`Object.prototype.hasOwnProperty.call(dto, key)`, `Object.keys(dto)`,
`Object.entries(dto)`, `for (const key in dto)` and a spread (`{ ...dto }`,
`{ ...stored, ...dto.nested }`). **Test the value instead:**
`dto[field] !== undefined`. `null` and `''` are values; keep them as "clear"
where the code means that. If the code needs presence, build a plain object from
the DTO by value tests at the seam (`buildFeeRateUpdate`), then test presence on
that object.

Whether a given check is live today depends on two facts, both measured:

- A field inherited through `PartialType(Base)` is **not** an own property
  (`inheritPropertyInitializers` copies initialised values only); a field the
  class body declares itself is. Do not lean on that: moving a field into the
  class body must not break a save.
- Mongoose 9 and the MongoDB driver both drop an `undefined` from a write, so a
  spread straight into a write is harmless. The harm is a DTO merged with stored
  values (the iOS login rail judged a matrix with Apple blanked), validated (a
  partial credit-score `weights` refused as "not a finite number"), or used to
  decide what was sent (a field list, an allowlist copy).

A service spec that passes a hand-built object never carries those keys. Feed the
service the output of `new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS)`, or go
through the route, and keep `src/common/swc-own-property.spec.ts` green: it pins
the premise, so a change to the transform cannot leave the other specs vacuous.

## Related

[deploy-lanes](../delivery/deploy-lanes.md)
