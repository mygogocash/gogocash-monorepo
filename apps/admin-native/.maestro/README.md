# Maestro device flows for the native admin

Install: https://maestro.mobile.dev/docs/getting-started/installation

`appId` is `co.gogocash.admin` and deep links use `gogocash-admin://` —
deliberately distinct from the customer app (`co.gogocash.app`,
`gogocash://`) so the two can be installed side by side. A test in
`src/__tests__/maestro-flows.test.ts` fails if a flow here points at the
customer bundle, and also fails if a flow selects a `testID` that no screen
renders.

## Prerequisites

This app is CNG with native modules (`expo-secure-store`,
`expo-image-picker`), so **Expo Go cannot run it** — build a dev client:

```bash
cd apps/admin-native && npm run ios
```

That runs `expo prebuild` first and generates `ios/` (git-ignored). No EAS
build quota is consumed. `EXPO_PUBLIC_API_URL` must point at the target API.

If CocoaPods dies with `Unicode Normalization not appropriate for ASCII-8BIT
(Encoding::CompatibilityError)`, its Ruby process did not inherit a UTF-8
locale — the build then fails with the misleading "sandbox is not in sync
with the Podfile.lock". Force the locale:

```bash
cd apps/admin-native/ios && LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install
```

Then re-run `npm run ios` with the same two variables exported. Observed with
Ruby 4.0.6 + CocoaPods 1.17.0.

## Run

Logged-out flows need no credentials:

```bash
cd apps/admin-native && npm run test:maestro
```

Authenticated flows need a **dedicated preview e2e admin (viewer role)**,
provisioned by a superadmin through the admin invite flow. Credentials live
in the local environment only:

```bash
ADMIN_EMAIL=... ADMIN_PASSWORD=... BRAND_ID=... npm run test:maestro:authenticated
```

The runner reports every missing variable and exits non-zero rather than
running zero flows and looking green.

The target API also needs `ADMIN_NATIVE_SESSION_ENABLED=true` (true on
preview) — without it `POST /admin/session/native/login` 404s and sign-in
stalls on the sign-in screen, which looks the same as a broken app.

## What the flows cover

| Flow | Credentials | Covers |
| --- | --- | --- |
| `auth-guard.yaml` | none | a protected route signed out lands on sign-in |
| `directory-signed-out.yaml` | none | the public directory, and its "opens web admin" labels |
| `authenticated/executive-read.yaml` | admin | read screen sourced from real endpoints |
| `authenticated/popup-history-read.yaml` | admin | the shared banner-slot-status derivation renders |
| `authenticated/money-path-interstitial.yaml` | admin | **the migration gate is actually mounted** |
| `authenticated/rbac-viewer.yaml` | admin + `BRAND_ID` | a viewer is not offered approve/reject |

`money-path-interstitial` is the one that cannot be replaced by a unit test:
`resolveMigrationGate` is covered as a pure function, but nothing else proves
it is wired into `app/_layout.tsx` — and an unmounted gate is exactly the
state this app was in before PR #1655, with money-path screens rendering
natively while every document said they resolved to web.

## CI

Local only. There is no native CI for this app: `.depot/workflows/`
`native-ios.yml` and `native-android.yml` are both hardcoded to
`working-directory: apps/app`.

## Related

- Web E2E with no native equivalent until now: `apps/admin/e2e/rbac.spec.ts`
- Customer-app flows and conventions this mirrors: `apps/app/.maestro`
