---
type: Directive
title: Continuous discovery
description: What to check before building anything. Real API responses or it didn't happen.
tags: [audience:internal, practice]
timestamp: 2026-07-27T00:00:00Z
---

# Continuous discovery

Before building any feature or refactor, execute this discovery process:

1. **Industry specs & best practices audit** — verify current ecosystem and
   framework guidelines. Ensure we are not using deprecated APIs or obsolete
   patterns.
2. **Workspace & dependency scan** — check existing code conventions, installed
   packages, and shared utility modules. Do not reinvent a wheel that is already
   installed.
3. **Real API truth** — ditch fake mock state when testing integration flows.
   **Real API responses or it didn't happen.**

## Why step 3 is load-bearing here

Admin without `NEXT_PUBLIC_API_URL` falls back to in-memory `/api/mock`, whose
offer ids look like `o1`, `o2`. Changes made there never reach Mongo or the
customer app — and mock responses have the wrong *shape*, which is how
[commission-parsing](../cashback/commission-parsing.md) bugs slip through
green local runs.
