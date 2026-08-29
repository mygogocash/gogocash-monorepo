---
type: Runbook
title: Play production access
description: Live production-access gate, closed-test receipt, and safe Android submit sequence.
tags: [audience:internal, delivery, android, google-play]
timestamp: 2026-08-29T00:00:00+07:00
---

# Play production access

## Current provider state (2026-08-29)

**Production listing is public.** Independent check (not Console):

https://play.google.com/store/apps/details?id=co.gogocash.app

- Install is available.
- Page reports **Updated on Aug 22, 2026**.
- Founder: production track is live.
- Executable receipt: `PLAY_PRODUCTION_ACCESS` is `granted` with
  `grantedOn: "2026-08-22"` in `scripts/check-play-production-access.mjs`.
- Gate: `npm run store-release:play-production-gate -- --profile production`
  exits 0.

The 2026-08-14 Console clock and the 2026-08-22 “in review” lock below are
historical. Do not treat them as current. IARC on the public page still shows
Rated for 3+ — that is [GGC-301](https://linear.app/gogocash/issue/GGC-301),
not a reason to re-gate production submits.

## Historical provider state (2026-08-14)

Verified in the GoGoCash Play Console on 2026-08-14 for:

- developer account: `7809578781158392361` (personal account);
- app: GoGoCash;
- package: `co.gogocash.app`;
- Play app ID: `4972038426485039964`; and
- issue: #1793.

Play reports:

- production track: inactive;
- production application: disabled until the closed-test requirement is met;
- required cohort: at least 12 opted-in testers for 14 continuous days;
- current cohort: 12 opted-in testers for 3 continuous days;
- remaining provider counter at readback: 11 days;
- managed publishing: off;
- internal track: 0.7.0, version code 72, active;
- closed Alpha: 0.5.1, version code 70, active; and
- Publishing overview: no pending changes after the version 72 Alpha draft was
  removed from review and discarded on 2026-08-14.

The closed release is not a public production release. The provider counter,
production-access approval, a successful production submission, and an actual
public rollout are separate receipts.

## 2026-08-22 track receipts (superseded 2026-08-29)

The Production row was **in review** on this date. Public listing later
proved publish — see Current provider state. Do not re-gate on this table.

EAS AAB: **0.9.0 (81)**, build `df9f7fc0-026e-46ef-ba73-3c1a553439ed`,
profile `production-closed`, git `6a9c6607`. Same artifact on multiple tracks.

| Track | Status 2026-08-22 | How |
| --- | --- | --- |
| Closed testing (`alpha`) | 81 already ingested (EAS `production-closed` submit). Re-upload of 81 is rejected (`Version code 81 has already been used`) | Add from library |
| Open testing (`beta`) | **Published** (full rollout). Console submit 20, 11:04 | Library / Open testing draft, then review |
| Production | **In review**, `Start full rollout`, managed publishing **off** | Console Publishing overview, not `eas submit --profile production` |

Submit profile `production-open` (`track: beta`, `releaseStatus: draft`) exists
for the next **new** version code. It cannot re-upload 81.

Play Console App access reviewer: `playstore-review@gogocash.co` (Thai-market
app account). Password only in Play Console. Paste kit:
[apps/app/store/play/DECLARATIONS.md](../../apps/app/store/play/DECLARATIONS.md).

On 2026-08-22, Console accepting a Production review **did not** flip
`PLAY_PRODUCTION_ACCESS` to `granted`. In-review was not a public listing.
The flip happened after the listing published (see Current provider state).

## Why the production submit failed (historical, #1793)

Before production access was granted, Play rejected the Android Publisher API
request with:

```text
Google Api Error: Invalid request - Precondition check failed.
```

The same bundle and service account could submit to internal testing because the
restriction was account/track policy, not binary validity or authentication.
Retrying the production profile could not bypass the policy gate.

## Allowed release lanes (granted 2026-08-22)

Use an explicit build ID. Never use `--latest` for a store submission.

Ask the gate before submitting anything to Play. It resolves the submit profile's
track out of `apps/app/eas.json`, so any future profile aimed at the production
track inherits the same receipt:

```bash
npm run store-release:play-production-gate -- --profile production-closed  # exit 0
npm run store-release:play-production-gate -- --profile production         # exit 0 (granted 2026-08-22)
```

```bash
cd apps/app

eas submit --platform android --profile production --id <REVIEWED_BUILD_ID>
eas submit --platform android --profile production-closed --id <REVIEWED_BUILD_ID>
```

`production-closed` still targets the closed `alpha` track. A successful
closed-track submission proves only store ingestion for that track. Build 72
is not eligible for this lane because it uses the normal `production` OTA
channel; build a fresh `production-closed` AAB before the next Alpha promotion.

## Recovery sequence

1. Keep the closed test live and keep at least 12 testers continuously opted in.
   Do not pause the track or remove testers while the counter is running.
2. Confirm the dashboard reports 14 continuous days and enables **Apply for
   production**.
3. Submit the Play production-access questionnaire and retain the provider
   acknowledgement. The clock reaching 14 days enables this application; it is
   not itself access, and the submit gate will keep refusing until step 5.
4. Wait for Play to grant production access.
5. Record the grant: set `status: "granted"` and `grantedOn: "<provider date>"`
   in `PLAY_PRODUCTION_ACCESS` in `scripts/check-play-production-access.mjs`,
   then confirm
   `npm run store-release:play-production-gate -- --profile production` exits 0.
   An undated grant is rejected on purpose.
6. Submit one reviewed AAB with the `production` profile and an explicit EAS
   build ID.
7. Verify that EAS completed and Play created the requested production draft.
8. Review the draft, countries, release notes, device changes, and warnings.
   Public rollout is a separate explicit operator decision.

The attempted closed 0.7.0 change was removed from review and its draft was
discarded on 2026-08-14. The existing closed track and tester cohort remained
active; the test was not paused and no tester was removed.

## 2026-08-14 release receipt

The uploaded and Play-signed Android bundle remains internal-only:

- version: 0.7.0;
- version code: 72;
- EAS build ID: `600fb0e9-81c4-446b-8cc9-237f3ce72ba5`;
- OTA channel: `production`, not the isolated `production-closed` channel;
- attempted Alpha promotion: removed from Google review and draft discarded;
- active Alpha release: 0.5.1, version code 70;
- tester continuity: 12 testers for 3 continuous days, unchanged; and
- Publishing overview: no pending changes.

No replacement `production-closed` build was started. A fresh isolated AAB
and explicit build ID are required before another Alpha promotion.

No production release, public rollout, credential, service-account role, or
managed-publishing setting was changed.

## Submit service account (answered 2026-08-18)

#1793 / #1857 asked whether the submit path's `gogocash-staging`-named identity
was harmless naming or a real environment mix-up. Play Console API access cannot
be queried from this repo (EAS holds the key), so the answer is the dated
operating receipt on Linear [GGC-255](https://linear.app/gogocash/issue/GGC-255),
not a re-derived inference:

- Android submit for `co.gogocash.app` now authenticates as
  `eas-play-submit@gogocash-7518f.iam.gserviceaccount.com` (production Firebase
  project, not `gogocash-staging`).
- Proof: `eas submit` on the closed Alpha track authenticated as that identity
  and returned `OLD_VERSION_CODE` — expected, because no replacement AAB was
  cut. That is closed-track ingestion proof only.
- The staging Expo Google Service Account key was **not** deleted. Founder
  keeps it until an explicit delete is requested.
- This does **not** open the production track. A production-named SA on a
  personal developer account still hits `Precondition check failed` until Play
  grants access and `PLAY_PRODUCTION_ACCESS` records a dated `grantedOn`.
