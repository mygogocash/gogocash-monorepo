# Maestro device flows for @gogocash/mobile

Install: https://maestro.mobile.dev/docs/getting-started/installation

## Prerequisites

- Android emulator or device
- **Dev client** APK (GoGoTrack) or Expo Go for limited UI-only flows
- App pointed at staging or local API (`EXPO_PUBLIC_API_URL`)

## Run

```bash
cd apps/app
npm run test:maestro
# or a single flow:
maestro test .maestro/flows/home.yaml

# Authenticated wallet (device + GOGOTRACK_AUTH_TOKEN or preflight evidence):
GOGOTRACK_AUTH_TOKEN=... npm run staging:maestro-wallet

# Bug hunt P0/P1 smoke (logged-out flows):
npm run bug-hunt:maestro
```

Set `appId` in flows matches `co.gogocash.app` (see `app.config.ts`).

## Subflows

- `subflows/leave-first-run-intro.yaml` — run it right after every
  `launchApp: clearState: true` that expects Home. A fresh install in a market
  with the first-run intro on opens the Welcome screens first, and the consent
  alert waits for Home. It taps "Get started", "Skip" or "Start earning" (all
  land on Home) and is a no-op when there is no intro.
- `subflows/dismiss-cookie-banner.yaml` — answers the consent prompt ("Allow
  analytics" native, "Accept all cookies" web) when it shows. Version-agnostic.

## CI

Optional manual workflow: `.github/workflows/maestro-smoke.yml` — not a PR gate.

## Related

- [docs/mobile-expo-delegation-plan.md](../../../docs/mobile-expo-delegation-plan.md) Phase 4
- Playwright web E2E: `apps/app/e2e/`
