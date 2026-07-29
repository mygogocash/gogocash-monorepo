# Store release evidence ledger

This ledger records evidence for issue #1124. A green source test or successful
EAS build is launch preparation, not proof that either store release is live.

## Release lanes

Run one reviewed platform at a time. Never submit `--latest` or use
`--platform all`.

```bash
cd apps/app

# Android production-backed closed cohort
eas build --platform android --profile production-closed
eas submit --platform android --profile production-closed --id <BUILD_ID>

# iOS production candidate, only after interactive Apple credentials exist
eas build --platform ios --profile production
eas submit --platform ios --profile production --id <BUILD_ID>

# Android final production release, only after Play grants production access
eas build --platform android --profile production
eas submit --platform android --profile production --id <BUILD_ID>
```

`submit.production.ios` intentionally has no `ascAppId` in source. Configure the
real numeric App Store Connect app through EAS credentials; never commit a fake
identifier. `assetlinks.json` intentionally remains empty until the real Play
App Signing SHA-256 is available.

## Agent-checkable gates (no founder console)

Run offline any time; add `--live` for public URL probes:

```bash
npm run store-release:agent-preflight
npm run store-release:agent-preflight:live
```

| Gate                                      | Owner | Current status | Required evidence                                                                                         |
| ----------------------------------------- | ----- | -------------- | --------------------------------------------------------------------------------------------------------- |
| Play listing asset dimensions             | Repo  | ✅             | Contract in `scripts/store-release-agent-preflight.mjs`                                                     |
| Legal + account-deletion public URLs      | Repo  | ✅             | Live probe 2026-07-29 — `evidence/store-release/issue-1124-agent-preflight-20260729T120356Z.md`           |
| Production API `/health`                  | Repo  | ✅ (health)   | `{"status":"ok"}` — exact Railway SHA still needs founder/release alignment                               |
| Committed `assetlinks.json` fail-closed   | Repo  | ✅ empty `[]` | Real Play signing SHA still blocked                                                                       |
| EAS production env **name** checklist     | Repo  | ✅ printed    | Values/file secrets remain founder (L0-01)                                                                |

## Human gates

| Gate                                           | Owner                   | Current status | Required evidence                                                                                                        |
| ---------------------------------------------- | ----------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Production Android + iOS Firebase files in EAS | Founder                 | Blocked        | Files + independently reviewed API fingerprints present; project IDs are `gogocash-7518f`; device OTP reaches production |
| Play app + closed track                        | Founder                 | Blocked        | `co.gogocash.app` entry, first accepted AAB, opt-in URL                                                                  |
| Play tester clock                              | Founder                 | Blocked        | Day 1 date and daily proof of at least 12 opted-in testers for 14 continuous days                                        |
| Play signing association                       | Founder + repo          | Blocked        | 32-pair SHA-256 committed, live assetlinks match, device verification                                                    |
| Apple credentials + ASC app                    | Founder                 | Blocked        | team, distribution certificate, provisioning profile, numeric ASC app ID                                                 |
| Store declarations + reviewer access           | Founder                 | Blocked        | submitted forms and working reviewer sign-in                                                                             |
| Closed-test withdrawal containment             | Founder + API owner     | Blocked        | exact closed-test env posture, successful restart, blocked settlement probe                                              |
| Physical-device acceptance                     | Founder + release owner | Blocked        | Android and iPhone receipts for auth, wallet, deep links, consent, and production API                                    |
| Store releases                                 | Founder                 | Blocked        | public App Store and Play listing URLs                                                                                   |

## Build and device evidence

Append one row per exact artifact. Do not overwrite failed or superseded rows.

| Date      | Source SHA | Platform/profile              | EAS build ID | App version/build | EAS environment | Artifact hash | Store track/build | Signing/config hash | Device/OS | API host                  | Owner | Result/evidence |
| --------- | ---------- | ----------------------------- | ------------ | ----------------- | --------------- | ------------- | ----------------- | ------------------- | --------- | ------------------------- | ----- | --------------- |
| _pending_ |            | Android / `production-closed` |              |                   | `production`    |               | Play `alpha`      |                     |           | `https://api.gogocash.co` |       |                 |
| _pending_ |            | iOS / `production`            |              |                   | `production`    |               | TestFlight        |                     |           | `https://api.gogocash.co` |       |                 |

## Privacy and release policy

- PostHog is the production analytics provider and remains consent-gated.
- Founder policy disables Sentry; `EXPO_PUBLIC_SENTRY_DSN` must stay unset.
- Native session replay remains disabled.
- GoGoTrack and GoGoPass are pinned off in every store-distributed v1 profile.
- Phone number and payout data must be declared from the shipped behavior.
- JavaScript-only fixes may use EAS Update only when `runtimeVersion` is
  compatible; native/config-plugin changes require a new store build.

Deep checks:
[PLAYSTORE_LAUNCH.md](./PLAYSTORE_LAUNCH.md),
[APPSTORE_LAUNCH.md](./APPSTORE_LAUNCH.md),
[production-closed-android-rollout.md](./production-closed-android-rollout.md),
[ota-rollout.md](./ota-rollout.md), and
[security-pentest-checklist.md](../apps/app/docs/security-pentest-checklist.md).
