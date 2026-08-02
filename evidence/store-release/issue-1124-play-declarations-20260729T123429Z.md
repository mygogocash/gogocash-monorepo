# #1124 — Play Data safety / declarations paste kit

Date (UTC): 2026-07-29T12:34:29Z  
Branch: `cursor/store-release-play-declarations-2f02`  
Owner: agent (repo kit only; console submit remains founder)

## What shipped

| Artifact | Path |
| --- | --- |
| Data safety answers | `apps/app/store/play/DATA_SAFETY.md` |
| Financial / IARC / App access | `apps/app/store/play/DECLARATIONS.md` |
| Contract test | `apps/app/src/__tests__/play-data-safety-declarations.test.ts` |

## Receipt

```text
npm test --workspace=@gogocash/mobile -- play-data-safety-declarations
→ Test Files  1 passed (1)
→ Tests  3 passed (3)
```

Pins:

- `eas.json` `production.env.EXPO_PUBLIC_ENABLE_GOTOTRACK=0`
- `eas.json` `production.env.EXPO_PUBLIC_ENABLE_GOGOPASS=0`
- `eas.json` `production.env.SENTRY_DISABLE_AUTO_UPLOAD=true`
- `production-closed` extends `production`
- Deletion URL `https://app.gogocash.co/account-deletion`

## Promote dry-run (same session)

`npm run promote:check` (dry-run, nothing pushed):

- `main` `21fc62e4` → `preview` `bfb42592`: **PROMOTABLE** (14 commits)
- `preview` → `production` `8e7db2de`: **PROMOTABLE** (10 commits)

Founder must run promote + push; agent must not push promote lanes.

## Still founder-blocked for #1124

1. L0-01 production Firebase google-services files on EAS `production`
2. Play app + closed track + 14-day / ≥12 testers
3. Play App Signing SHA → `assetlinks.json`
4. Paste kit into Play Console + reviewer account credentials
5. Apple / ASC credentials
6. Closed-test withdrawal containment (`PRODUCTION_CLOSED_TEST_MODE`)
7. Device OTP + PostHog consent evidence
8. Align/promote `main` → `preview` → `production` then exact deploy SHA
