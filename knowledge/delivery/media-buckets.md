---
type: Environment
title: Media buckets
description: Per-environment R2 buckets, and why the staging bucket is load-bearing for production.
tags: [audience:internal, delivery, content]
timestamp: 2026-07-26T00:00:00Z
---

# Media buckets

Each Railway environment writes uploaded catalog media to its own Cloudflare R2
bucket, served from its own public host.

| Railway env | `R2_BUCKET` | `R2_PUBLIC_BASE_URL` |
| --- | --- | --- |
| `preview` | `gogocash-catalog-staging` | `https://media-staging.gogocash.co` |
| `production` | `gogocash-catalog-production` | `https://media.gogocash.co` |

Both hosts are in the client image allowlist, because both are reachable from
production data — see below.

## ⚠️ The staging bucket is load-bearing for production

Production is **not** self-contained. Live `api.gogocash.co` offer rows still
reference `media-staging.gogocash.co` for **3 R2-hosted assets**, written back
when production pointed at the staging bucket. Production now writes to
`media.gogocash.co`, but those older refs were never rewritten.

**Consequence:** deleting or garbage-collecting `gogocash-catalog-staging`, or
retiring the `media-staging.gogocash.co` DNS record, breaks images in
**production**. Treat that bucket as production infrastructure until the 3 rows
are migrated and re-verified against the live catalog.

Removing `media-staging.gogocash.co` from the client allowlist has the same
effect and is the easier mistake to make, since it looks like tidying up a
non-production host.

## Related

[environments](./environments.md) — the hosts each environment serves.
[media-storage](../content/media-storage.md) — the upload path and its fallbacks.
