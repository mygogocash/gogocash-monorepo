---
type: Policy
title: Media storage
description: GCS in production, a local fallback in dev, and why staging uploads fail without creds.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Media storage

## Non-production

When GCS auth fails locally, uploads fall back to `apps/api/.local-media/` with
`local-media:` refs. Admin's `pathImage()` streams them via
`/admin/stored-media/stream`.

## Railway staging has no fallback

Staging API runs with `NODE_ENV=production`, so **the local fallback is off**.
Admin offer-logo uploads there need both on `gogocash-api`:

- `GOOGLE_APPLICATION_CREDENTIALS` — a **service-account JSON**
- `GCS_CATALOG_BUCKET`

## User ADC does not work

`gcloud auth application-default login` produces `invalid_grant` /
`invalid_rapt`. Local uploads need service-account JSON, not user credentials.

## Profile avatars

Use `StoredMediaService` with `PROFILE_AVATARS`. Wiring requirement:
**`UserModule` must export `UserService`**, and `AuthModule` must import
`UserModule`.

Avatar upload is **web-only** on native — display from the session `avatar_url`;
`POST /user/profile/avatar` is a web path.

## Related

[uploads](../admin/uploads.md) — the multipart content-type trap.
