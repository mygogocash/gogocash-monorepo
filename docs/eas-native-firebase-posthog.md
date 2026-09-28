# Native Firebase + PostHog on EAS (#1124 L0-01 / L0-06)

## Policy

- **Errors:** PostHog Error Tracking captures handled JS exceptions. Native
  crash reports come from EAS Observe (`expo-observe`) and from Play Console
  (Android vitals) and App Store Connect / Xcode Organizer.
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
# expect: GOOGLE_SERVICES_JSON + ANDROID_FIREBASE_API_FINGERPRINT_SHA256
# expect: ANDROID_APP_SIGNING_CERT_SHA1 (after L0-01)
# expect: NO EXPO_PUBLIC_SENTRY_DSN
```

## Still human — native google-services files (L0-01 AC)

Railway only has the **JS** Firebase config keys. Phone OTP / native Google Sign-In
need the Android + iOS service files from Firebase console for **`gogocash-7518f`**:

1. Firebase console → project `gogocash-7518f`
2. Confirm Android app `co.gogocash.app` + iOS app exist. Copy the **Play App
   Signing certificate SHA-1** from Play Console and register it on the Android
   Firebase app. SHA-1 creates the type-1 Android OAuth client used by Google
   Sign-In; the Play SHA-256 is separately required for App Links.
3. After registering SHA-1, re-download `google-services.json` and download
   `GoogleService-Info.plist` to a **local
   gitignored path** (never commit; committed repo files are still
   `gogocash-staging` and must fail the helper below).
4. Validate + print fingerprints / `eas env:create` commands (no API keys printed):

```bash
# from repo root — paths are local downloads, not the committed staging files
npm run store-release:l0-01-firebase-files -- \
  --android ./google-services.prod.json \
  --android-app-signing-sha1 AA:BB:CC:... \
  --ios ./GoogleService-Info.prod.plist
```

5. From `apps/app` after `eas login`, run the printed `eas env:create` lines for
   `GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICE_INFO_PLIST`,
   `ANDROID_FIREBASE_API_FINGERPRINT_SHA256`,
   `ANDROID_APP_SIGNING_CERT_SHA1`,
   `IOS_FIREBASE_API_FINGERPRINT_SHA256`, and
   `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` on environment `production`.

(`app.config.js` already prefers these env names over the committed staging files.)

6. Rebuild native: `eas build -p android --profile production-closed` (preferred
   closed cohort) or `production`; iOS after Apple creds.
7. On the installed Play artifact, confirm Google and phone auth land in
   **`gogocash-7518f`**, not `gogocash-staging`, then verify logout and relaunch.

## Preview / staging PostHog

Use a **distinct** PostHog project (not 214303). Set on EAS environment `preview`
the same way. Do not reuse the production `phc_` key on preview builds.
