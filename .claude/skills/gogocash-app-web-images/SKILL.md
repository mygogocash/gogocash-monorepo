---
name: gogocash-app-web-images
description: >
  Publish and scan the customer web nginx image (gogocash-app-web) for
  GoGoCash. Use when Images.yml fails, Trivy HIGH hits libcrypto3/libssl3,
  preview.gogocash.co serves a stale commit, Dockerfile.web* changes, or GHCR
  digest repin is mentioned.
---

# App-web GHCR image + preview digest

`.depot/workflows/images.yml` Trivy-scans **only** `gogocash-app-web`
(issue #1112 cutover). API/admin/backup bakes are not that evidence loop.

Bake file: `apps/app/Dockerfile.web.depot` via `docker-bake.hcl` (`linux/amd64`).
Railway-direct builds use `Dockerfile.web.railway` (no BuildKit secret mounts).
Cloud Run rollback: `Dockerfile.web`.

## Preview app is a digest pin, not a git branch

`gogocash-app-preview` has **no GitHub source trigger**. CI's `repin-preview`
job pins it to the digest **this Images run** scanned, using
`RAILWAY_PREVIEW_WRITE_TOKEN`. If Images fails, repin is skipped and
`preview.gogocash.co/env-manifest.json` stays on the previous commit.

Production `@gogocash/mobile` is GitHub-sourced on branch `production` — it
can move even when Images is red. Do not treat that as preview-app proof.

## Trivy HIGH on nginx Alpine openssl

Runtime is `FROM nginx:alpine`. That tag lags Alpine's openssl. Images is
fail-closed on HIGH/CRITICAL (`--exit-code 1`, ignorefile `.trivyignore.yaml`).

Fix is **upgrade in the nginx runtime layer**, on all three Dockerfiles, in
the same RUN that prepares conf.d (before `USER nginx` where that exists):

```
apk add --no-cache --upgrade libcrypto3 libssl3 libexpat libuuid
```

Do **not** waive a CVE that already has a published Alpine package (examples:
CVE-2026-14456 in `libcrypto3` `3.5.8-r0`; util-linux HIGHs in `libuuid`
`2.42.3-r0`). `.trivyignore.yaml` is only for reviewed, purl-scoped,
**expiring** exceptions (see `image-size`).

Contracts in `scripts/ci-workflows.test.mjs` (openssl / expat / libuuid).
Images.yml runs that file **before** bake.

## When Images is red after a product PR

1. Read Trivy table in `depot ci logs` / diagnose (library, CVE, installed vs
   fixed version).
2. If Alpine already published the fixed apk, add/keep the runtime `apk`
   upgrade — do not wait for `nginx:alpine` to rebuild.
3. Merge that Dockerfile change, let auto-promote hit `preview`, wait for
   Images SUCCESS + Repin SUCCESS, then promote production.

`npm run promote:status` shows preview app digest vs served
`env-manifest.json` commit. Mismatch = stale pin.

Manual fallback: [docs/depot-railway-image-cutover.md](../../../docs/depot-railway-image-cutover.md).
