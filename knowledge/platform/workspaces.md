---
type: Policy
title: npm workspaces
description: Hoisting is inconsistent. Install at root; resolve failures by changing cwd.
tags: [audience:internal, platform]
timestamp: 2026-07-26T00:00:00Z
---

# npm workspaces

npm workspaces **hoist inconsistently** in this repo.

## Rules

- Install **at the monorepo root**, never inside a workspace. Local checkouts and
  worktrees use **`bun install`**: `bunfig.toml` makes Bun rebuild its lock from
  `package-lock.json` on every run, keep npm's flat layout, hold new releases for
  seven days and run install scripts only for the packages named in
  `trustedDependencies`. `package-lock.json` is still the only lockfile, and CI, the
  Docker images and EAS still run **`npm ci`**, which also works locally. Like
  `npm ci`, `bun install` fails when `package.json` and `package-lock.json`
  disagree. Change dependencies with npm so the lockfile stays the source of truth:
  the Bun lockfile is frozen, so `bun add` fails instead of editing `package.json`
  alone.
- Bun and npm approve install scripts differently. npm's `allowScripts` pins exact
  versions. Bun's `trustedDependencies` lists package names only, so Bun runs the
  scripts of a trusted package at whatever version the lockfile names.
  `npm run test:dependency-hygiene` checks that the two lists agree and that every
  locked copy of a trusted package is an approved version, but it runs at pre-push
  and in CI, so it cannot undo a script that an earlier `bun install` already ran.
  On a branch that changes `package-lock.json` or the `trustedDependencies` or
  `allowScripts` list in the root `package.json`, install with **`npm ci`**, or run
  that check before the first `bun install`. agent-doctor follows the same rule: the
  fix it prints is `npm ci` when any of the three differs from the merge base with
  `origin/main`, when that cannot be told, or when Bun is not installed, and
  `bun install` otherwise. Run `rm -f bun.lock bun.lockb` before any `bun install`:
  Bun reads them instead of `package-lock.json`. On a machine with Bun, agent-doctor
  refuses to pass while one exists, and it puts `rm -f <the leftover files> &&` in
  front of every install fix it prints, `npm ci` included.
- If a `-w <workspace>` command fails module resolution, run it from inside
  `apps/app` or `apps/admin` instead.
- To run the built API when resolution breaks:

```
NODE_PATH=./node_modules node dist/main
```

## Why this matters for gates

`.githooks/pre-push` is **path-filtered**: a change under `apps/api` runs only
the API gates, while root config (`package.json`, `package-lock.json`,
`turbo.json`, `tsconfig*.json`, `knip.json`) or `cloudbuild/` **fans out to
every workspace**.

Any change under `packages/` also fans out — those are consumed from source, so
all three apps transpile them.
