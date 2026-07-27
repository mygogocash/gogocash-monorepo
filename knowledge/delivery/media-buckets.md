---
type: Environment
title: Media buckets
description: Per-environment R2 buckets, and why the staging bucket is load-bearing for production.
tags: [audience:internal, delivery, content]
timestamp: 2026-07-27T00:00:00Z
---

# Media buckets

Each Railway environment writes uploaded catalog media to its own Cloudflare R2
bucket, served from its own public host.

| Railway env  | `R2_BUCKET`                   | `R2_PUBLIC_BASE_URL`                |
| ------------ | ----------------------------- | ----------------------------------- |
| `preview`    | `gogocash-catalog-staging`    | `https://media-staging.gogocash.co` |
| `production` | `gogocash-catalog-production` | `https://media.gogocash.co`         |

Both hosts are in the client image allowlist, because both are reachable from
production data — see below.

## Brand-media object keys

New command-owned offer uploads use a readable, immutable hierarchy:

```text
brands/<brand-slug>/<offer-id>/logo/<owner>-<attempt>-<sha256>.webp
brand-banners/<brand-slug>/<offer-id>/banner/<owner>-<attempt>-<sha256>.webp
```

The readable prefix makes Cloudflare operations searchable by brand and offer.
The cryptographic suffix is still required: it proves durable-command ownership,
keeps one-year CDN caching safe, and gives every rollback attempt an immutable
target. Existing objects retain their legacy key shape and cleanup proof.

Readable keys do not by themselves deduplicate bytes. Offer replacement cleanup
reclaims superseded, globally unreferenced objects. Sharing one object across
regional offers belongs in the future canonical Brand model, where all references
can point to one brand-owned URL and the global deletion fence can prove it is
unused before removing it.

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

## Cloudflare Image Resizing (opt-in)

Customer app `optimizedImageUrl` **defaults to passthrough**. On 2026-07-27,
`/cdn-cgi/image/...` on both media hosts often hung 6–12s with 0 bytes while the
same raw R2 WebP logos/covers returned in <50ms — so every brand tile looked
stuck. Catalog uploads are already WebP, so raw is the fast path.

Re-enable only after CF resizing is healthy:

```bash
EXPO_PUBLIC_CF_IMAGE_RESIZING=1
```

## Related

[environments](./environments.md) — the hosts each environment serves.
[media-storage](../content/media-storage.md) — the upload path and its fallbacks.
