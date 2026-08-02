# GoGoTrack Store Privacy Contract

This contract covers only the GoGoTrack native detector and store privacy answers. The broader app-wide App Store privacy nutrition labels and Google Play Data safety form remain tracked by `REL-02` in `apps/app/docs/security-pentest-checklist.md`.

## Source Of Truth

- `apps/app/app.config.ts` wires `./plugins/withGototrackUsageAccess`.
- `apps/app/plugins/withGototrackUsageAccess.js` injects one Android restricted permission: `android.permission.PACKAGE_USAGE_STATS`.
- `apps/app/modules/gototrack-detector/expo-module.config.json` is Android-only: `"platforms": ["android"]`.
- The managed Expo app has no committed native `android/` or `ios/` app manifests.

## Requested Native Access

| Platform | GoGoTrack native access | Store privacy answer |
| --- | --- | --- |
| Android | `android.permission.PACKAGE_USAGE_STATS` via Android Usage Access. | Declare Usage Access/restricted permission. Purpose: user-enabled foreground supported-merchant detection for cashback activation. |
| iOS | No GoGoTrack native detector and no GoGoTrack-specific native permission. | No GoGoTrack-specific App Store privacy entry until an iOS detector is implemented. |

## Explicit Non-Goals

- No `android.permission.QUERY_ALL_PACKAGES`.
- No `android.permission.BIND_NOTIFICATION_LISTENER_SERVICE`.
- No `<service` notification-listener declaration.
- No `android.permission.ACCESS_FINE_LOCATION`.
- No `android.permission.CAMERA`.
- No `android.permission.RECORD_AUDIO`.
- No `android.permission.READ_CONTACTS`.
- No raw UsageEvents timeline upload.
- No broad installed-app inventory upload.
- No notification content, keyboard input, screenshots, or screen recording.

## What Is Actually Transmitted And Retained (#973)

Written from the code, not the other way round. Every claim below is enforced by a
behavioural test rather than by asserting that this file contains a sentence — the
earlier guardrail only checked the prose, which is how the contract and the code
drifted apart.

**Only enabled-merchant packages leave the device.** Both detection upload paths
filter the foreground package against the enabled merchant catalogue before
calling the API, so opening a banking, health or messaging app produces no
request at all. The allowlist **fails closed**: while the catalogue is loading,
or if its fetch failed (or the native SharedPreferences allowlist is empty),
nothing is uploaded.

- `apps/app/src/gototrack/detectionRunner.ts` — foreground JS runner filter
- `apps/app/modules/gototrack-detector/android/.../GototrackMonitorService.kt` —
  background native monitor filter (synced via `syncBackgroundPromptConfig`)
- `apps/app/src/__tests__/gototrack-detection-runner.test.ts` — non-merchant
  package ⇒ `api.detect` never called
- `apps/app/src/__tests__/gototrack-nudge.render.test.tsx` — empty catalogue ⇒
  nothing uploaded

**An unmatched observation keeps no identifying fields.** When the server does not
match a merchant it stores no `package_name`, no `url` and no
`notification_text`. Nothing reads them on such a row: the collection's only
reader is the activation-evidence lookup, which filters `matched: true`.

- `apps/api/src/gototrack/gototrack.service.ts` — the write path
- `apps/api/src/gototrack/gototrack.service.spec.ts` — unmatched ⇒ none of the
  three persisted; matched ⇒ package name still persisted

**Detection events expire after 90 days.** A Mongo TTL index deletes each row 90
days after the observation it records: the tracking window the customer shop page
discloses ("within 30 day") plus the confirm window ("within 30 day"), plus 30
days of slack for a Missing Order dispute raised at the end of it.

- `apps/api/src/gototrack/schemas/gototrack-detection-event.schema.ts`
- `apps/api/src/gototrack/schemas/gototrack-detection-event.schema.spec.ts`

**Detection data is not forwarded to analytics.** The only analytics event on this
path, `gototrack_merchant_detected`, carries `merchant_id`, `detection_method` and
`confidence` — never a package name, URL or notification text — and it is emitted
only when a merchant matched. That is what makes the Data safety answer below
("not shared for advertising or analytics") accurate rather than aspirational.

**A merchant is live only when someone says so.** `enabled` defaults to `false`,
so a merchant added without an explicit decision is not detected and not shown.

## Google Play Data Safety

Google defines collection as user data transmitted off the device. GoGoTrack should therefore be declared from the data that the app actually transmits, not from local-only UsageStats reads.

For GoGoTrack MVP:

- Declare the Android Usage Access/restricted permission because the manifest requests `android.permission.PACKAGE_USAGE_STATS`.
- If the detection endpoint receives a merchant package name, detect URL, or equivalent merchant-app identifier, include the relevant Google Play Data safety type for app inventory/app activity, such as `App activity > Installed apps`.
- Mark GoGoTrack detection collection as optional/user-controlled because it requires the GoGoTrack setting and Android Usage Access grant.
- Mark the purpose as app functionality for cashback activation.
- Do not mark this GoGoTrack data as shared for advertising or analytics monetization.
- Do not declare broad app inventory collection unless the code starts uploading broad package inventory.

## App Store Privacy

GoGoTrack currently has no iOS detector and no iOS native permission. Do not add a GoGoTrack-specific App Store privacy answer until an iOS detector exists. If one is added later, review it against Apple's Usage Data categories and update this contract, tests, and in-app disclosure copy before release.

## Change Rule

Any GoGoTrack native permission, native platform, detection payload, or disclosure-copy change must update:

- this contract,
- `apps/app/src/__tests__/gototrack-store-privacy-contract.test.ts`,
- `apps/app/docs/security-pentest-checklist.md`,
- the in-app GoGoTrack Usage Access disclosure copy.

## References

- Google Play Data safety form: https://support.google.com/googleplay/android-developer/answer/10787469
- Android app data-use declaration guidance: https://developer.android.com/privacy-and-security/declare-data-use
- Apple App Store user privacy and data use: https://developer.apple.com/app-store/user-privacy-and-data-use/
