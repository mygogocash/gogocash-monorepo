# Store release evidence ledger

This ledger records evidence for issue #1124. A green source test or successful
EAS build is launch preparation, not proof that either store release is live.

## OTA-first gate (preserve native build quota)

Before dispatching ANY native build:
**Does this diff touch native code (`android/`, `ios/`), a native dependency, an `EXPO_PUBLIC_*` variable read by a config plugin, an Expo SDK version, or a native build setting in `eas.json`?**

- **If NO:** Stop. Do NOT rebuild native binaries. Publish via Expo OTA update (`eas update`) instead. See [`knowledge/delivery/ota-vs-native.md`](../knowledge/delivery/ota-vs-native.md).

  **First confirm the OTA would reach anyone.** `runtimeVersion` follows
  `appVersion`, so an update only reaches installs already on that version. Bump
  `version` for a native build and the OTA lane silently loses its audience
  until both stores ship it — the publish prints `Published!` and exits 0
  regardless.

  ```sh
  npm run store:live-version
  ```

  If a platform reports `OTA reaches nobody`, publishing is a no-op there. Ship
  the native release first, or publish from the version the stores serve. This
  was the live state on 2026-09-03: stores served iOS 1.0.4 / Android 1.0.5
  against source 1.0.7.
- **If YES:** Proceed with native build lanes below.

## Expo Free cliff check (do this in the same breath)

Free has **no overage pricing** — crossing a limit is an outage, not an invoice.
The two counters have **different data sources**, so they are checked
differently (see [cost-budget](../knowledge/practice/cost-budget.md)):

- [ ] **EAS cloud builds under 9 this month, either platform?** Free allows
      15 iOS + 15 Android. **This one is automated** — it needs a build *count*,
      not a billing endpoint:

      ```sh
      npm run cost:eas-build-quota      # exits non-zero on over-quota or unknown
      ```

      These are only consumed when a **Depot lane failed and someone fell back
      to cloud** — so a rising count means the Depot lane is broken, not that
      usage grew. Fix the lane rather than spending quota.

- [ ] **EAS Update MAU under 600?** Ceiling is 1,000, at which OTA delivery
      stops silently — no error, updates just stop reaching phones. Crossing it
      is a growth milestone, so this fires on success, not on failure.
      **Still manual** — MAU has no reachable data source. Read it at
      https://expo.dev/accounts/gogocash/settings/billing

If either is over its warn line, re-upgrade the Expo plan **before** the lane
dies, not after.

## Release lanes

Run one reviewed platform at a time. Never submit `--latest` or use
`--platform all`.

```bash
cd apps/app

# Android production (granted 2026-08-22) — explicit build ID only
eas build --platform android --profile production
eas submit --platform android --profile production --id <BUILD_ID>

# Android closed cohort
eas build --platform android --profile production-closed
eas submit --platform android --profile production-closed --id <BUILD_ID>

# iOS production candidate, only after interactive Apple credentials exist
eas build --platform ios --profile production
eas submit --platform ios --profile production --id <BUILD_ID>
```

Ask the gate before every Play submit:

```bash
npm run store-release:play-production-gate -- --profile production
```

It exits `0` with `grantedOn: 2026-08-22`. An undated grant still fails closed.
Never `--latest`. Public listing:
https://play.google.com/store/apps/details?id=co.gogocash.app

### Current Android production gate (#1793, granted 2026-08-22)

The GoGoCash Play account is a personal account. Play required a closed test
with 12 testers opted in for 14 **continuous** days, then an approved
production-access application, before the production track accepted any API
write. That clock is **historical**. The public listing (Install, Updated Aug
22, 2026) is the grant. `PLAY_PRODUCTION_ACCESS` is `granted`.

Standing rules now:

- `eas submit --platform android --profile production --id <BUILD_ID>` is
  allowed after the gate exits 0;
- do not read the old 14-day clock as the current gate;
- do not treat an internal or closed-track release as the public listing
  (the public listing is the URL above); and
- keep `production-closed` for Alpha-only AABs.

Build 0.7.0/version code 72 remains internal-only. It uses the normal
`production` OTA channel, so the attempted closed Alpha promotion was removed
from review and discarded on 2026-08-14. Alpha remains active on 0.5.1/version
code 70, and no replacement `production-closed` AAB has been started. See
[`knowledge/delivery/play-production-access.md`](../knowledge/delivery/play-production-access.md)
for the live provider receipt and remaining sequence.

`submit.production.ios.ascAppId` holds the **real numeric** App Store Connect
app id in source (committed in #1261). It identifies a public listing, so it is
not a credential. Never replace it with a placeholder — a shaped one passes a
presence check and fails only at submit;
`store-launch-config-contract.test.ts` fails the suite on anything non-numeric.
`assetlinks.json` publishes the production Play App Signing SHA-256 for
`co.gogocash.app` (#1966). Do not swap it for the upload-key fingerprint.

## Agent-checkable gates (no founder console)

Run offline any time; add `--live` for public URL probes:

```bash
npm run store-release:agent-preflight
npm run store-release:agent-preflight:live
npm run store-release:eas-capability
```

### EAS capability (M1 / GGC-208)

`npm run store-release:eas-capability` fails closed when `EXPO_TOKEN` is empty
or unset, otherwise confirms `eas whoami --non-interactive` resolves and prints
**only** the account handle — never the token. Run it first on a fresh Cloud
Agent boot before any `eas env:list`, `eas build`, or `eas submit`.

`EXPO_TOKEN` lives on the **Cursor Cloud env `gogocash`** (created at expo.dev →
Account → Access Tokens) and is founder-owned; it must never be pasted into chat
or committed to git. It **injects only on a new agent boot** — a token added to
the Cloud env does not reach an agent that was already running, which is the
detail that most often looks like "the token isn't set" when it is.

| Gate                                      | Owner | Current status | Required evidence                                                                                         |
| ----------------------------------------- | ----- | -------------- | --------------------------------------------------------------------------------------------------------- |
| Play listing asset dimensions             | Repo  | ✅             | Contract in `scripts/store-release-agent-preflight.mjs`                                                     |
| Legal + account-deletion public URLs      | Repo  | ✅             | Live probe 2026-07-29 — `evidence/store-release/issue-1124-agent-preflight-20260729T120356Z.md`           |
| Production API `/health`                  | Repo  | ✅             | `{"status":"ok"}` on tip `44a9c59b` — `evidence/store-release/issue-1124-production-promote-20260730T013102Z.md` |
| Committed `assetlinks.json` Play SHA      | Repo  | ✅ #1966     | Production Play App Signing SHA-256 for `co.gogocash.app`; live hosts update on web deploy                  |
| EAS production env **name** checklist     | Repo  | ✅ printed    | Includes `ANDROID_APP_SIGNING_CERT_SHA1`; values/file secrets remain founder (L0-01)                       |
| EAS agent capability (M1 / GGC-208)       | Repo + Founder | ◐ token founder-owned | `npm run store-release:eas-capability` — fails closed without `EXPO_TOKEN`; else `eas whoami` handle only, no token print |
| Play Data safety + declarations paste kit | Repo  | ✅           | `apps/app/store/play/DATA_SAFETY.md` + `DECLARATIONS.md` pinned by `play-data-safety-declarations` tests  |
| L0-01 Firebase file local validator       | Repo  | ✅           | `npm run store-release:l0-01-firebase-files` — rejects staging; fingerprints + eas commands; no key print |
| iOS App Privacy + ASC paste kit           | Repo  | ✅           | `apps/app/store/ios/{APP_PRIVACY,DECLARATIONS,LISTING}.md` pinned by `ios-app-privacy-declarations` tests |
| AASA fail-closed + nginx JSON MIME        | Repo  | ✅ preview + production live | preview digest pin `18e7b1f9…` + prod GitHub deploy on tip `44a9c59b` — `issue-1124-preview-app-digest-pin-*` + `issue-1124-production-promote-*` |
| Closed-beta invite send path (#1157)      | Repo  | ✅ API | `POST /admin/closed-beta/invite` + dryRun; see `docs/closed-beta-invite-email.md` — send only after Play opt-in URL exists |
| Promote `preview → production`            | Repo  | ✅ shipped | Tip `d808f53e` (aligned main/preview/production 2026-07-30); #1203/#1204 + promote evidence on tip |

## Human gates

| Gate                                           | Owner                   | Current status | Required evidence                                                                                                        |
| ---------------------------------------------- | ----------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Production Android + iOS Firebase files in EAS | Founder                 | Blocked        | Download prod files → local validator PASS → EAS `production` secrets; project `gogocash-7518f`; device OTP proof        |
| Play app + internal/closed tracks              | Founder                 | ◐ active / gated | App 4972038426485039964 exists; internal 0.7.0/72; Alpha 0.5.1/70; fresh `production-closed` AAB + opt-in URL required |
| Play tester clock                              | Founder                 | ✅ granted 2026-08-22 | Public listing https://play.google.com/store/apps/details?id=co.gogocash.app ; run `npm run store-release:play-production-gate -- --profile production` (exit 0) |
| Play Google OAuth signing association          | Founder + repo          | Blocked        | Play App Signing SHA-1 registered in Firebase; refreshed JSON passes type-1 OAuth validator; device Google login         |
| Play App Links signing association              | Founder + repo          | Blocked        | 32-pair SHA-256 committed, live assetlinks match, device verification                                                    |
| Apple credentials + ASC app                    | Founder                 | Blocked        | team, distribution certificate, provisioning profile, numeric ASC app ID                                                 |
| Store declarations + reviewer access           | Founder                 | ◐ kits ready   | Play `store/play/*` + iOS `store/ios/*`; evidence = submitted forms + working reviewer sign-in                            |
| Closed-test withdrawal containment             | Founder + API owner     | ◐ names ready  | Apply printed posture → restart → blocked settlement probe                                                               |
| Physical-device acceptance                     | Founder + release owner | Blocked        | Android and iPhone receipts for auth, wallet, deep links, consent, and production API                                    |
| Store releases                                 | Founder                 | ✅ Play live / iOS live | Play https://play.google.com/store/apps/details?id=co.gogocash.app (verified 2026-08-29, Updated Aug 22, 2026). iOS 1.0 Ready for Distribution. |

## Native build preconditions (1.0.13)

The `eas-build-pre-install` script in `apps/app/package.json` runs
`scripts/check-expo-sdk-alignment.mjs` on every EAS build. While
`apps/app/expo-sdk-alignment.json` lists a pending package or an open proof, it
refuses every release build: store distribution, or the production
environment, which is every profile except `development`, `preview` and
`gototrack` on either platform (#5161). After `npm ci`,
`eas-build-post-install` re-checks the installed tree, so a release build also
fails when any package outside the reviewed held set is off the matrix. Before
the first 1.0.13 release build:

- Done on 7 Nov 2026 (#5161): the 14 packages that were under
  `pendingBeforeProductionBuild` are on the Expo SDK 58.0.22 matrix, with
  `react-native-screens` 4.30.1 moved together with `expo-router` 58.0.29, and
  the list is empty. A later SDK bump that leaves packages below the matrix
  lists them there again; the app suite fails on an unlisted one, and on a
  second copy of any matrix package.
- On a preview build of that aligned tree, run the
  `android-expo-modules-v2-runtime` smoke, and delete the entry. Record these
  on #5161:
  - the result;
  - the commit SHA;
  - the resolved `expo-modules-core` and `expo-modules-v2-react` versions;
  - the EAS build ID, or the Depot run URL for a `--local` build.

  The build log's `[expo-sdk-alignment]` lines also prove the hooks ran.
- On a preview build of the same commit on iOS and one on Android (the Android
  build above can serve), run the `react-native-screens-4.30.1-device` check,
  and delete the entry. `react-native-screens` moved 4.28.0 to 4.30.1 inside
  1.0.13, beside the held `react-native-safe-area-context` 5.9.1 and
  `react-native-reanimated` 4.7.0, a pairing outside the Expo matrix. On each
  platform: cold start, switch to every tab, push and pop a stack screen, open
  and dismiss a modal, and open a deep link and go back. Record these on #5161:
  - the result per platform;
  - the commit SHA and the resolved `react-native-screens` version;
  - both EAS build IDs.
- Build the first 1.0.13 release binaries from that proven commit, or from a
  descendant whose lockfile diff touches no native package.
- Before the first staging OTA (`scripts/ota-update-staging.sh`) from a tree
  with the 7 Nov alignment, run `eas build:list --runtime-version 1.0.13
  --platform all` and retire from testers any 1.0.13 binary built from a commit
  before the alignment: the preview profile uses the `staging` channel, and its
  JS would run on the older native code. On 7 Nov 2026 that list was empty
  (the newest build of any profile was 1.0.12).
- On the first 1.0.13 iOS build, check the status-bar style on a device: React
  Native 0.88.1 moved status-bar ownership to the root view controller.

## Build and device evidence

Append one row per exact artifact. Do not overwrite failed or superseded rows.

| Date      | Source SHA | Platform/profile              | EAS build ID | App version/build | EAS environment | Artifact hash | Store track/build | Signing/config hash | Device/OS | API host                  | Owner | Result/evidence |
| --------- | ---------- | ----------------------------- | ------------ | ----------------- | --------------- | ------------- | ----------------- | ------------------- | --------- | ------------------------- | ----- | --------------- |
| _not started_ |       | Android / `production-closed` |              |                   | `production`    |               | Play `GoGoCash Alpha` |                     |           | `https://api.gogocash.co` |       | Fresh isolated AAB required; build 72 is internal-only on `production` channel |
| 2026-07-31 | `4ea4d0a8` | iOS / `production`            | `e12a0743-1eaf-4f12-bbbc-5b9e37b43e21` | 0.3.2 (10)        | `production`    | _not recorded_ | App Store submission `64251591-0394-46a3-a9d5-10d3111b83bd` |                     | reviewed on iPad Air 11-inch (M3) | `https://api.gogocash.co` | Founder | **REJECTED 2026-08-13** — Guideline 4.8 (four social providers, no equivalent option) and 5.1.2(i) (cookie prompt without ATT). Backfilled 2026-08-14 from `eas build:list`; this row was `_pending_`, so the reviewed artifact could not be reconstructed from the repo. ASC shows it as version record "1.0"; the binary is 0.3.2. |
| 2026-08-13 | `99435117` | iOS / `production`            | `5787b870-6c9d-438d-b5ea-e676e268c72c` | 0.6.0 (15)        | `production`    | _not recorded_ | not submitted     |                     |           | `https://api.gogocash.co` | Founder | **Do not submit** — predates both fixes; still offers Google on iOS (4.8) and still ships "Accept all cookies" (5.1.2(i)). |
| 2026-08-13 | `0620343a` | iOS / `production`            | `d9928e0b-fbee-409c-9e4c-72dea9953f7a` | 0.7.0 (18)        | `production`    | _not recorded_ | not submitted     |                     |           | `https://api.gogocash.co` | Founder | **Do not submit** — built hours after the rejection and looks like the obvious resubmission, but carries neither fix; would be rejected on both counts. |
| 2026-08-14 | `32580ec7` | iOS / `production`            | `2ddf744b-6ec1-45e3-bed5-90c3c1614cc0` | 0.7.0 (19)        | `production`    | n/a — cancelled | not submitted     |                     |           | `https://api.gogocash.co` | Agent   | **CANCELLED, wrong source.** Started from the main checkout (`codex/fix-1497-posthog-drift`, 1 file uncommitted) while the intended tree was a worktree on `main`; `32580ec7` predates #1807 so it carried neither fix. Caught by comparing EAS `gitCommitHash` against the intended SHA. Lesson: verify git state **at the build directory**, not in whichever tree you last ran `git` in. |
| 2026-08-14 | `ebe0fb95` | iOS / `production`            | `228adb1f-46e9-4fc4-bec6-8b5d941dc382` | 0.7.0 (20)        | `production`    | sha256 not published by EAS; IPA 41 MB, artifact `vAdeld2bSDX026VkGWLuFfzW6Mt-tDukSs568IViQCY.ipa` | TestFlight upload 2026-08-14 (EAS submission `4ce0fc0e-ee20-4768-839c-d8c9577a4098`), then **SUBMITTED FOR APP REVIEW 2026-08-14** by the founder in ASC against version record `1.0`, replacing the rejected build 10. | Team `N66J8AA6TA`, `get-task-allow=false`, `beta-reports-active=true` | **4.8 verified on device** — founder confirmed the social row is absent on the installed build. OTA ruled out as an explanation: no update exists for runtime `0.7.0` (the production branch carries only 0.6.0 and 0.5.0), so a 0.7.0 binary runs its embedded JS, and build 18's embedded JS *does* show Google — therefore the device was running build 20. **5.1.2(i) NOT device-verified** — the consent wording was covered statically only (IPA has zero ATT keys, `NSPrivacyTracking=false`, tests pin that no native string says "cookie"). The prompt shows once per install, so re-checking it needs a fresh install. | `https://api.gogocash.co` | Founder | Resubmission candidate. Contains both App Review fixes (`ebe0fb95` descends from `5b6b8442`/#1807). Binary verified from the downloaded IPA: `co.gogocash.app`, 0.7.0 (20), min iOS 16.4; **zero** `NSUserTrackingUsageDescription` / `NSPrivacyTrackingDomains` / `SKAdNetworkItems`; `PrivacyInfo.xcprivacy` → `NSPrivacyTracking=false`; only usage string is `NSFaceIDUsageDescription`; no ad or attribution SDK among 14 embedded frameworks. Static checks only — the consent prompt and sign-in screen still need on-device QA. |
| 2026-08-22 | `ebe0fb95` | iOS / `production`            | `228adb1f-46e9-4fc4-bec6-8b5d941dc382` | 0.7.0 (20)        | `production`    | same IPA as row above | ASC version record `1.0` — **Waiting for Review** 2026-08-22 after A1 (`appstore-review@gogocash.co`, Sign-in required on) + A2 (4.1 reply). Password not recorded in git. | same as row above | Founder: 1 Item Submitted modal; status Waiting for Review | `https://api.gogocash.co` | Founder | **A3 done.** Same 0.7.0 (20) IPA. Do not upload a new build while this review is open. Recovery plan: `docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md`. |
| 2026-08-22 | `6a9c6607` | Android / Play Console Production | `df9f7fc0-026e-46ef-ba73-3c1a553439ed` | 0.9.0 (81)        | `production`    | same AAB as Open testing | Founder sent **Production** 81 (`Start full rollout`) from Publishing overview. | Play App Signing | Console UI | `https://api.gogocash.co` | Founder | **Published.** Public listing https://play.google.com/store/apps/details?id=co.gogocash.app reports Updated Aug 22, 2026. Verified Install 2026-08-29. `PLAY_PRODUCTION_ACCESS` `grantedOn: 2026-08-22`. |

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
