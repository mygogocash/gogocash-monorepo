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

- Run **`npm ci` at the monorepo root**, never inside a workspace.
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
