---
name: gogocash-app-testing
description: >
  Run GoGoCash customer-app tests the canonical way. Use when testing apps/app,
  a vitest file, render tests, typecheck of the mobile workspace, or when Jest
  is about to be invoked under apps/app. Vitest configs differ; Jest is the API
  workspace.
---

# Customer app tests are Vitest, not Jest

Workspace: `apps/app` (`@gogocash/mobile`). API tests are a different skill
(`gogocash-api-testing`).

## Canonical commands

From repo root:

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/<file>.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/<file>.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

From `apps/app`:

```bash
npm test                         # vitest.config.ts (logic)
npm run test:render              # vitest.render.config.ts (RTL / happy-dom)
npm run test:gototrack           # targeted GoGoTrack unit + render
```

Do **not** `npx jest` or `npx vitest` without the workspace config. Render
tests in the unit config miss the render setup and fail for environment
reasons, not product reasons.

## What to pin

- Behavior at the screen/hook boundary, not private implementation trivia.
- New overlay copy: `translateCopy(english, "th")` and `"vi"` (see
  `gogocash-i18n`).
- New `EXPO_PUBLIC_ENABLE_*`: Dockerfile ARG + eas.json pins
  (`gogocash-feature-flags`).

CI jobs: `CI / app · tests (3 shards + merge)` and `CI / app · typecheck + lint`. Pre-push runs the same path filter
when `apps/app/` changes.

## E2E vs unit

`npm run test:e2e -w @gogocash/mobile` is Playwright against a running stack.
Repo-level `npm run e2e` brings up docker-compose Mongo + API + web. Do not
treat a green Vitest run as E2E proof. See `knowledge/testing/`.

Depot also runs the preview-safe specs against `https://preview.gogocash.co`
(`.depot/workflows/e2e-preview.yml`, advisory). A new spec reaches that shared
environment only via `PREVIEW_SAFE_SPECS`, and only if it performs no checkout,
withdraw submit, affiliate-link open or OTP send.
