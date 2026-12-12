---
type: Policy
title: Media storage
description: Cloudflare R2 in preview and production, a local fallback in dev, and why preview uploads fail without R2 settings.
tags: [audience:internal, content]
timestamp: 2026-12-12T00:00:00Z
---

# Media storage

Uploaded media goes to **Cloudflare R2** through the S3 SDK
(`apps/api/src/media/r2-object-storage.service.ts`). Buckets and public hosts
per environment: [media-buckets](../delivery/media-buckets.md). The API has no
Google Cloud Storage client any more (checked 2026-12-12); some setting and
prefix names still start with `GCS_` from that time.

## Non-production

When `NODE_ENV` is not `production`, uploads fall back to
`apps/api/.local-media/` (or `MEDIA_LOCAL_STORAGE_DIR`) with `local-media:`
refs. Admin's `pathImage()` streams them via `/admin/stored-media/stream`.

## Preview has no fallback

The hosted preview and production APIs run with `NODE_ENV=production`, so
**the local fallback is off**. Uploads there need the R2 settings on the API:
`R2_BUCKET`, `R2_ENDPOINT`, `R2_PUBLIC_BASE_URL`, `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY`.

## Profile avatars

Use `StoredMediaService` with `PROFILE_AVATARS`. Wiring requirement:
**`UserModule` must export `UserService`**, and `AuthModule` must import
`UserModule`.

Avatar upload is **web-only** on native — display from the session `avatar_url`;
`POST /user/profile/avatar` is a web path.

## Related

[uploads](../admin/uploads.md) — the multipart content-type trap.
