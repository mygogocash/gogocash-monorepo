---
type: Runbook
title: Play production access
description: Live production-access gate, closed-test receipt, and safe Android submit sequence.
tags: [audience:internal, delivery, android, google-play]
timestamp: 2026-08-14T00:00:00+07:00
---

# Play production access

## Current provider state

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

## Why the production submit fails

Before production access is granted, Play rejects the Android Publisher API
request with:

```text
Google Api Error: Invalid request - Precondition check failed.
```

The same bundle and service account can submit to internal testing because the
restriction is account/track policy, not binary validity or authentication.
Retrying the production profile cannot bypass the policy gate.

## Allowed release lanes while gated

Use an explicit build ID. Never use `--latest` for a store submission.

```bash
cd apps/app

# Allowed while production access is gated.
eas submit --platform android --profile production-closed --id <REVIEWED_BUILD_ID>

# Blocked until Play grants production access. Do not retry while gated.
eas submit --platform android --profile production --id <REVIEWED_BUILD_ID>
```

`production-closed` targets the closed `alpha` track. A successful closed-track
submission proves only store ingestion for that track. Build 72 is not eligible
for this lane because it uses the normal `production` OTA channel; build a
fresh `production-closed` AAB before the next Alpha promotion.

## Recovery sequence

1. Keep the closed test live and keep at least 12 testers continuously opted in.
   Do not pause the track or remove testers while the counter is running.
2. Confirm the dashboard reports 14 continuous days and enables **Apply for
   production**.
3. Submit the Play production-access questionnaire and retain the provider
   acknowledgement.
4. Wait for Play to grant production access.
5. Submit one reviewed AAB with the `production` profile and an explicit EAS
   build ID.
6. Verify that EAS completed and Play created the requested production draft.
7. Review the draft, countries, release notes, device changes, and warnings.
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
