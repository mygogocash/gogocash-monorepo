# Native Firebase + PostHog on EAS (#1124 L0-01 / L0-06)

## Policy

- **Sentry:** unused. Never set `EXPO_PUBLIC_SENTRY_DSN` (see `docs/sentry-native-eas.md`).
- **PostHog:** product analytics for native + web. Production project **214303**.
- **Firebase:** web already uses production project `gogocash-7518f` on Railway.
  Native EAS still needs the matching **google-services files** as EAS file secrets
  (committed `apps/app/google-services.json` is still `gogocash-staging`).

## Already done (2026-07-28)

| Item | Where |
| --- | --- |
| Remove shaped fake Sentry DSN from `eas.json` | PR for #1124 |
| Bind `environment: production` / `preview` on store profiles | same PR |
| Copy PostHog + Firebase **web** keys from Railway → EAS `production` | expo.dev project env |
| Copy Google web client id (prod `347313…`) → EAS `production` | expo.dev |

Verify names only:

```bash
# Repo-side name checklist (no secrets; also gates Play assets + legal URLs)
npm run store-release:agent-preflight

cd apps/app
eas env:list --environment production --format short
# expect: EXPO_PUBLIC_POSTHOG_*, EXPO_PUBLIC_FIREBASE_*, EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID
# expect: GOOGLE_SERVICES_JSON + ANDROID_FIREBASE_API_FINGERPRINT_SHA256 (after L0-01)
# expect: NO EXPO_PUBLIC_SENTRY_DSN
```

## Still human — native google-services files (L0-01 AC)

Railway only has the **JS** Firebase config keys. Phone OTP / native Google Sign-In
need the Android + iOS service files from Firebase console for **`gogocash-7518f`**:

1. Firebase console → project `gogocash-7518f`
2. Confirm Android app `co.gogocash.app` + iOS app exist; add Play App Signing SHA-256
3. Download `google-services.json` and `GoogleService-Info.plist`
4. Upload as EAS **file** secrets on environment `production`:

```bash
cd apps/app
eas env:create --name GOOGLE_SERVICES_JSON --type file \
  --value ./google-services.prod.json \
  --environment production --visibility secret --non-interactive
eas env:create --name GOOGLE_SERVICE_INFO_PLIST --type file \
  --value ./GoogleService-Info.prod.plist \
  --environment production --visibility secret --non-interactive
```

(`app.config.js` already prefers these env names over the committed staging files.)

5. Rebuild native: `eas build -p android --profile production` (and iOS after Apple creds)
6. Confirm Firebase Auth console shows the OTP against **`gogocash-7518f`**, not `gogocash-staging`

## Preview / staging PostHog

Use a **distinct** PostHog project (not 214303). Set on EAS environment `preview`
the same way. Do not reuse the production `phc_` key on preview builds.
