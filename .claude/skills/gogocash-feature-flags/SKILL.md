---
name: gogocash-feature-flags
description: >
  Add or change GoGoCash customer EXPO_PUBLIC_ENABLE_* flags without shipping
  an accidental enable. Use when adding a feature flag, hide/show a surface,
  editing featureFlags.ts, eas.json env, or Dockerfile ARG defaults. Unset
  means enabled (fail-open).
---

# EXPO_PUBLIC_* flags are fail-open

Canonical: [knowledge/compliance/fail-open-feature-flags.md](../../../knowledge/compliance/fail-open-feature-flags.md).

`apps/app/src/config/featureFlags.ts`:

```ts
function resolveFeatureEnabled(value: string | undefined): boolean {
  return value !== "0";
}
```

Metro inlines `process.env.EXPO_PUBLIC_*` at **build** time. If a Docker
`ARG` or EAS env entry is **omitted**, the value is `undefined` → **enabled**.

That leaked GoGoPass and My Rating onto beta/production.

## Every new unlaunched `EXPO_PUBLIC_ENABLE_*`

1. Document in `apps/app/.env.example`.
2. `ARG EXPO_PUBLIC_ENABLE_FOO=0` in **both** `Dockerfile.web.railway` and
   `Dockerfile.web.depot` (same ARG set; sourcemap contract asserts parity).
3. Pin `"0"` on every unlaunched EAS profile in `apps/app/eas.json`.
4. Source-pin regression test (see `credit-score-flag.test.ts` /
   `expo-public-enable-flags.test.ts`).
5. Row in `docs/railway-env-matrix.md`.

`apps/app/src/__tests__/expo-public-enable-flags.test.ts` fails CI when a new
fail-open flag is read in `featureFlags.ts` without `ARG …=0` in both web
Dockerfiles. **Launched** fail-open flags (credit-score) are allowlisted and
must not gain a `=0` default.

## Hosted web export

`EXPO_PUBLIC_WEB_BUILD_HOSTED=1` arms `scripts/webExportEnvGuard.mjs`. The
guard demands `ACCOUNT_DATA_SOURCE=backend` and matching API/frontend/APP_ENV
pairs. A missing ARG silently used to fall back to staging URLs — that is how
beta pointed at api-staging.

Bake args for hosted export live in `docker-bake.hcl`. Do not invent a third
list of EXPO_PUBLIC keys; keep Dockerfile ARG sets in sync.

## PostHog / money

PostHog flags are reversible **UI** only. Never gate wallet, withdraw, mint,
or conversion on a PostHog flag. See `gogocash-posthog`.

OTA can ship JS-read `EXPO_PUBLIC_*` values in a compatible update; native
plugin/manifest consumers still need an EAS rebuild (`gogocash-ota-vs-native`).
