---
type: Runbook
title: Local stack
description: Running the apps by hand, and pointing local UI at a remote API.
tags: [audience:internal, testing]
timestamp: 2026-07-26T00:00:00Z
---

# Local stack

## Full local

Align both API URLs to the local API, then seed an admin user:

```
NEXT_PUBLIC_API_URL=http://localhost:8080
EXPO_PUBLIC_API_URL=http://localhost:8080
npm run seed:local-admin
```

Seeded local admin is `admin@gogocash.co` / `1234`. This is a throwaway value in
a local database only — it is not a credential, never reuse the pattern, and
nothing outside a local Docker Mongo should ever accept it.

Ports are listed in [environments](../delivery/environments.md).

## Local UI, remote API

Point `NEXT_PUBLIC_API_URL` / `EXPO_PUBLIC_API_URL` at dev or staging. **No
local Mongo or API required.** This is usually the fastest way to reproduce a
data-shaped bug, because it uses real response shapes — see
[mock-mode](../admin/mock-mode.md).

## Cross-app work

Prefer `npm run e2e`, or a manual stack with **every app on the same API host**.
Mixed hosts produce failures that look like bugs and are not.
