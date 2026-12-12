---
type: Policy
title: Media storage
description: Stored media uploads go to Cloudflare R2 (no local write fallback), old local-media refs still stream, and uploads fail without R2 settings.
tags: [audience:internal, content]
timestamp: 2026-12-12T00:00:00Z
---

# Media storage

Uploaded media goes to **Cloudflare R2** through the S3 SDK
(`apps/api/src/media/r2-object-storage.service.ts`). Buckets and public hosts
per environment: [media-buckets](../delivery/media-buckets.md). The API has no
Google Cloud Storage client any more (checked 2026-12-12); some setting and
prefix names still start with `GCS_` from that time.

## Every environment needs R2 settings

`StoredMediaService` writes to R2 in every environment, local dev included
(checked 2026-12-12): nothing in its upload path writes to local disk any more.
One route skips it: a superadmin's `POST /google-drive/upload` writes straight
to Google Drive. Without the R2 settings (`R2_BUCKET`, `R2_ENDPOINT`,
`R2_PUBLIC_BASE_URL`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) uploads fail.

## Old local refs

Uploads made under the old local fallback carry `local-media:` refs under
`apps/api/.local-media/` (or `MEDIA_LOCAL_STORAGE_DIR`). Admin's `pathImage()`
still streams them via `/admin/stored-media/stream`.

## Original archive

After the R2 write in `StoredMediaService.upload`, the original
full-resolution image of a public upload is archived to Google Drive (best
effort). Uploads that go through `putCommandOwned`, such as a category default
banner, are not archived. Without Drive credentials the upload
still succeeds, the original is not archived, and a warning is logged.

## Profile avatars

Use `StoredMediaService` with `PROFILE_AVATARS`. Wiring requirement:
**`UserModule` must export `UserService`**, and `AuthModule` must import
`UserModule`.

Avatar upload is **web-only** on native — display from the session `avatar_url`;
`POST /user/profile/avatar` is a web path.

## Related

[uploads](../admin/uploads.md) — the multipart content-type trap.
