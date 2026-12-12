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
  seven days and run install scripts only for the packages in `allowScripts`.
  `package-lock.json` is still the only lockfile, and CI, the Docker images and EAS
  still run **`npm ci`**, which also works locally. Like `npm ci`, `bun install`
  fails when `package.json` and `package-lock.json` disagree. Change dependencies
  with npm so the lockfile stays the source of truth: the Bun lockfile is frozen,
  so `bun add` fails instead of editing `package.json` alone.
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
