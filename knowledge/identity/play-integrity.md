---
type: Policy
title: Play Integrity on money routes
description: PLAY_INTEGRITY_MODE is the only switch (default off); the guard runs last; never store tokens, nonces or device IDs.
tags: [audience:internal, identity, money-path]
timestamp: 2026-10-20T00:00:00+07:00
---

# Play Integrity on money routes

Google Play attests, per request, that a withdraw money action came from our
unmodified Android binary, installed from Play, on a genuine device. The API
decodes and checks the verdict. Full design and rollout runbook:
[docs/PLAY_INTEGRITY_PLAN.md](../../docs/PLAY_INTEGRITY_PLAN.md).

**Status:** implemented, default off. Every Play Console response has been on
since 2026-10-20. Waiting on the founder's decoding service account, app
`1.0.10` on the Play production track, then a shadow rollout.

## Rules

1. **`PLAY_INTEGRITY_MODE` on `gogocash-api` is the only switch**
   (`off` / `shadow` / `enforce` / `require`; unset means off; an unknown
   value means shadow). There is no `EXPO_PUBLIC_*` flag: the challenge route
   answers `{ enabled: false }` when the mode is off and the app sends
   nothing. The brake is in [kill-switches](../delivery/kill-switches.md).
2. **`PlayIntegrityGuard` goes last** in `@UseGuards(...)`, after
   `FirebaseAuthGuard`, `TermsAcceptanceGuard` and any `RateLimitGuard`. The
   nonce must be consumed only after Firebase auth has passed, because the
   app's 401-refresh retry replays the same headers.
3. **Every guarded route declares `@PlayIntegrityAction(...)`.** A guarded
   route without it is a 500 by design. A new money route adds its action to
   `PLAY_INTEGRITY_ACTIONS` (API) and to the `PlayIntegrityAction` union in
   `apps/app/src/withdraw/playIntegrity.ts`. A nonce minted for one action is
   refused on every other.
4. **Never store or log the token, the nonce, certificate digests, the raw
   payload or any device identifier.** Google's Play Integrity terms forbid
   using the API to fingerprint or track users or devices. Verdict rows keep
   labels only and expire after 90 days.
5. **Erasure and export are hand-maintained lists.** Both collections are
   wired into `purgeDueAccountDeletions` and the PDPA gatherer through
   `PlayIntegrityMemberDataService`. A new Play Integrity collection must be
   added there too; nothing fails if it is forgotten.
6. **The `X-Play-Integrity-*` headers are Android only.** Do not add them to
   the web CORS allow-list and do not attach them on web: the preflight would
   fail and break web withdrawals.
7. **`enforce` lets tokenless requests through; `require` refuses them.** The
   API has no platform header, so old Android builds, web, iOS, LINE and
   MiniPay all look the same. `require` is a founder decision, not a rollout
   step. `POST /withdraw/request-manual` stays `tokenOptional` even though
   native Android sends a token there, because the MiniPay web client shares
   the route and cannot attest.
8. **Play Console response changes reach production immediately.** The
   verdict parser must keep tolerating unknown fields and enum values, and
   unknown values must never count as a pass.
9. **The client never blocks itself.** `getPlayIntegrityHeaders` never throws;
   any failure degrades to no token, and the server mode decides. Every submit
   attempt gets a fresh challenge and token, including idempotent retries.
10. **The native module is not OTA-able.** Changes under
    `apps/app/modules/play-integrity` need a `version` bump and a store build
    ([ota-vs-native](../delivery/ota-vs-native.md)).

## Where builds land

Sideloaded builds are never Play-recognized: `production-gototrack` and
`production-push-internal` talk to the production API; `preview`, `gototrack`
and `development` (EAS internal distribution) talk to preview. Play-track
builds on preview are `closedtest` and `staging-gogopass`; on production they
are `production`, `production-closed` and `production-gogopass`. Under
`enforce`, testers must use `production` or `production-closed` for money
actions on production.

## Source

`apps/api/src/play-integrity/` (mode, guard, verdict policy, decoder,
schemas), `apps/api/src/withdraw/withdraw.controller.ts` (seven guarded
routes), `apps/app/modules/play-integrity/` (Kotlin, library 1.6.0),
`apps/app/src/withdraw/playIntegrity.ts`.
