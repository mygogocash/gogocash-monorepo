# Firebase on EAS native builds

`EXPO_PUBLIC_FIREBASE_*` values are **inlined at native build time** from **EAS secrets / environment variables on expo.dev** — not from GitHub Actions runner env (remote `eas build` workers do not receive runner exports) and not from `$VAR` placeholders in `eas.json` (those are passed literally).

## Required keys

| Variable                           | Source                                        |
| ---------------------------------- | --------------------------------------------- |
| `EXPO_PUBLIC_FIREBASE_API_KEY`     | Firebase console → Project settings → Web app |
| `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` | Same                                          |
| `EXPO_PUBLIC_FIREBASE_PROJECT_ID`  | Same                                          |
| `EXPO_PUBLIC_FIREBASE_APP_ID`      | Same                                          |

Set in EAS (required before native store builds):

```bash
cd apps/app
eas secret:create --name EXPO_PUBLIC_FIREBASE_API_KEY --value ... --type string
# repeat for AUTH_DOMAIN, PROJECT_ID, APP_ID
```

`eas.json` profiles do **not** embed Firebase keys.

For **OTA updates** (`eas update --environment preview`), Firebase is also
inlined from the EAS `preview` environment. The former
`.github/workflows/ci-staging.yml` publisher is retired. An operator must use
the reviewed EAS environment and record the source/runtime/build-channel
contract; source tests reject staging profiles that point at production.

## Authorized domains

Phone OTP requires authorized domains for:

- `app.gogocash.co`
- `app-staging.gogocash.co`
- Local dev: `localhost` (Expo web)

Railway `app-web` host must be listed if testing Firebase on deployed web.

## Railway web parity

Railway `app-web` uses the same `EXPO_PUBLIC_FIREBASE_*` build args — see `docs/railway-env-matrix.md` and `Dockerfile.web.railway`.

## Related

- [store-release-checklist.md](./store-release-checklist.md)
- [apps/app/docs/api-integration.md](../apps/app/docs/api-integration.md)

## Native phone OTP (@react-native-firebase/auth)

Since app version **0.2.0**, native builds sign in with phone OTP through
`@react-native-firebase/auth`. Play Integrity is the default app verification;
when it fails (sideloaded preview APKs, or devices with broken DICE attestation
such as Solana Seeker — Firebase status **17028**), `sendNativePhoneOtp`
retries once with `forceRecaptchaFlowForTesting` so the browser reCAPTCHA flow
can still deliver SMS. Web keeps the Firebase JS SDK + invisible reCAPTCHA;
both feed the same `POST /auth/log-in` exchange.

**Owner setup (one-time, Firebase console → gogocash-staging):**

1. Add an **Android app** with package `co.gogocash.app` (Project settings →
   Your apps). Add the app's **SHA-1 and SHA-256** fingerprints (EAS:
   `eas credentials` → Android → keystore fingerprints) so Play Integrity
   verification works. Preview APK SHA-256 example:
   `5593c241081cefb1ba92195ebd05790f1f039349e0bf638d16663453e15493c4`.
2. Download `google-services.json` and provide it to builds either as an EAS
   file secret — `eas secret:create --name GOOGLE_SERVICES_JSON --type file
--value ./google-services.json` (the config reads the env path) — or commit
   it at `apps/app/google-services.json` (it contains no private keys).
3. iOS later: same flow with `GoogleService-Info.plist` /
   `GOOGLE_SERVICE_INFO_PLIST`.

Until the file is present, prebuild deliberately omits the
`@react-native-firebase/app` plugin (see `app.config.js`) and that binary
reports "Native phone sign-in is unavailable in this build." — nothing breaks.

Production additionally requires independently reviewed SHA-256 fingerprints:
`ANDROID_FIREBASE_API_FINGERPRINT_SHA256` for the Android file's native API key
and `IOS_FIREBASE_API_FINGERPRINT_SHA256` for the plist API key. Store the
fingerprints in the EAS production environment. The build gate compares them
without logging either raw API key; production never falls back to the
committed staging files.

Production Android Google Sign-In also requires
`ANDROID_APP_SIGNING_CERT_SHA1`. This is the public Play App Signing certificate
SHA-1, normalized by the validator, and is deliberately independent from the
API-key SHA-256 pins above. Register it on Firebase app `co.gogocash.app`, then
re-download `google-services.json`; the build gate requires a matching type-1
Android OAuth client in that file. The Play certificate SHA-256 is published in
`apps/app/well-known/assetlinks.production.json` (#1966).

**Test numbers:** Firebase console → Authentication → Sign-in method → Phone →
"Phone numbers for testing". `+66 999999999` / `654321` is registered; test
numbers skip real SMS and work on native once the Android app is registered.

**Runtime note:** 0.1.0 binaries (APK ≤ 39) lack the native module and stay on
the 0.1.0 OTA runtime — this JS never reaches them.
