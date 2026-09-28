# Production-backed Android closed testing

This lane uses production data but isolates the Play closed-test cohort from
the normal production OTA channel. It does not authorize a build, submission,
or money movement by itself.

## Release contract

- Source: a clean commit present at the aligned tips of `main`, `preview`, and
  `production`.
- EAS build profile: `production-closed`.
- EAS environment: `production`.
- API and web: `https://api.gogocash.co` and `https://app.gogocash.co`.
- Runtime: app version `0.3.2`; OTA channel `production-closed`. Older `0.3.1`
  closed-track artifacts cannot receive `0.3.2` auth updates; build and submit a
  new artifact instead of forcing runtime compatibility.
- Play submit profile: `production-closed`; Android track `GoGoCash Alpha`
  (closed testing — not the system track named `alpha`).
- GoGoTrack and GoGoPass: disabled.

Never use `--latest` for submission. Record the reviewed build ID and submit
that exact artifact:

```bash
cd apps/app
eas build --platform android --profile production-closed
eas submit --platform android --profile production-closed --id <BUILD_ID>
```

After Play accepts the AAB and you have the opt-in URL, send cohort invites
via `POST /admin/closed-beta/invite` (dry-run first) — see
[closed-beta-invite-email.md](./closed-beta-invite-email.md).

The submit profile owns the Play track. Do not add an unsupported `--track`
override to the command.

## Build-time fail-closed gate

The root `eas-build-pre-install` hook runs
`scripts/validate-production-mobile-build-env.mjs`. Production and
production-closed builds stop before dependency installation unless all of the
following are available through the EAS production environment:

- `GOOGLE_SERVICES_JSON`
- `ANDROID_FIREBASE_API_FINGERPRINT_SHA256`
- `ANDROID_APP_SIGNING_CERT_SHA1`
- `EXPO_PUBLIC_FIREBASE_API_KEY`
- `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`
- `EXPO_PUBLIC_FIREBASE_PROJECT_ID`
- `EXPO_PUBLIC_FIREBASE_APP_ID`
- `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`
- `EXPO_PUBLIC_POSTHOG_KEY`
- `EXPO_PUBLIC_POSTHOG_HOST`

The validator pins the production Firebase project, validates the native
package/app identity, compares the native API key to its independently reviewed
SHA-256 fingerprint, requires a type-1 Android OAuth client for
`co.gogocash.app` whose certificate hash matches the independently reviewed
Play App Signing SHA-1, compares the web OAuth client against the public runtime
configuration, and never prints credential values. Native and web Firebase app
IDs/API keys are intentionally different app registrations.
The PostHog host and SHA-256 fingerprint of the approved public project key are
pinned without committing the key itself.
PostHog Error Tracking captures handled JS exceptions. Native crash reports
come from EAS Observe (`expo-observe`) and from Play Console (Android vitals)
and App Store Connect / Xcode Organizer.

The committed Digital Asset Links response is deliberately empty until Play
provides the real app-signing SHA-256. Do not replace it with placeholder text.
A build may proceed without App Links, but rollout acceptance cannot.

## Withdrawal containment

The API has three independent controls:

| Setting                                | Effect                                                               |
| -------------------------------------- | -------------------------------------------------------------------- |
| `WITHDRAWALS_ENABLED=false`            | Master brake; stops request and settlement paths.                    |
| `WITHDRAWAL_REQUESTS_ENABLED=false`    | Stops new bank-transfer and MiniPay requests.                        |
| `WITHDRAWAL_SETTLEMENTS_ENABLED=false` | Stops signatures, chain broadcasting, admin approval, and mark-paid. |

Start closed testing with (also printed by
`npm run store-release:agent-preflight`):

```text
PRODUCTION_CLOSED_TEST_MODE=true
WITHDRAWALS_ENABLED=true
WITHDRAWAL_REQUESTS_ENABLED=true
WITHDRAWAL_SETTLEMENTS_ENABLED=false
```

This allows bank-transfer and MiniPay requests to enter the pending queue while
preventing settlement. The legacy on-chain `POST /withdraw` route performs a
chain broadcast in the same call, so it fails before reservation while
settlement is paused. In closed-test mode the API refuses to boot unless all
three withdrawal values above are explicit and exact. An explicitly named
approver may exit closed-test mode and enable settlement only after the cohort
cap, total budget, rollback owner, and evidence destination are recorded in the
release issue. Set the master brake to `false` for any unexplained money-path
behavior.

## Required human gates

Before a build:

1. Name the production Firebase project and confirm the production API accepts
   only the intended primary/secondary project IDs.
2. Name the release owner, triage owner, and withdrawal approver.
3. Record the per-tester withdrawal cap and total cohort budget.
4. Set and restart the API with the exact closed-test withdrawal posture above;
   record the successful startup and a blocked settlement probe.
5. Remove tester email addresses from public issue text; keep the list in the
   access-controlled Play Console or approved CRM.
6. Confirm Play data-safety, financial-feature, app-access, content-rating,
   privacy, and terms declarations.
7. Run the preflight tests and verify consent-allowed and consent-denied
   PostHog behavior from the installed artifact before inviting the cohort.

Stopping Play distribution prevents new installs only. Installed binaries can
still reach production; withdrawal switches and server-side authorization are
the operational rollback boundary.
