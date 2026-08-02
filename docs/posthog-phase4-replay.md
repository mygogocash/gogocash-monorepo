# PostHog Phase 4 — Privacy-Safe Web Replay (PH-4.1)

Session replay is **web-only**, gated by a deny-by-default route allowlist,
dual consent, and deterministic sampling paused at 0. This doc is the
enablement checklist for anyone raising the sample rate above 0.

## What changed in PH-4.1

- `apps/app/src/analytics/sessionReplayPolicy.ts` inverted the previous
  route **blocklist** into a route **allowlist**
  (`SESSION_REPLAY_ALLOWLIST_PREFIXES`). Any route not explicitly reviewed
  and added is blocked by default — new screens ship privacy-safe.
- `shouldRecordSessionReplay()` now requires **both**
  `product_analytics` AND `session_replay` consent (previously only
  `session_replay`).
- `SESSION_REPLAY_SAMPLE_RATE` reads
  `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE`, clamped to `[0, 0.1]`, default
  `0`. A bad or missing env value can never exceed the reviewed ceiling.
- `forceReplaySamplingOff()` is a privacy-failure kill switch: any runtime
  error in the gate (e.g. a masking assertion failing) calls it, which
  forces the **effective** sample rate to 0 for the rest of the process —
  independent of the configured rate.

## Allowlisted route groups (safe to record)

| Prefix | Feature group |
| --- | --- |
| `/` | Home |
| `/discover` | Discovery |
| `/brand` | Discovery |
| `/category` | Discovery |
| `/shops`, `/shop` | Shops |
| `/quest` | Quest |
| `/golink` | GoLink |
| `/privacy-notice`, `/term-of-use`, `/terms-of-service` | Legal |
| `/language` | Preferences |
| `/gototrack` | GoGoTrack (activation funnel) |

## Denied route groups (never recorded, by omission)

Auth (`/login`, `/register`, `/auth/callback`, `/account-setup`), account/
profile (`/profile/*`, `/favorite`, `/referral`), wallet (`/wallet`,
`/withdraw/*`, `/method/*`), billing (`/billing`, `/subscription`,
`/pricing`, `/membership`, `/credit-score`), missing-order
(`/missing-orders`), KYC/phone/age verification (`/profile/verify-phone`,
`/profile/cf-phone`, `/age-verification`), cashback account-linking
(`/link-mycashback`), checkout, and support-sensitive surfaces
(`/support`, `/privacy-center`).

Adding a new safe route requires a deliberate PR that appends to
`SESSION_REPLAY_ALLOWLIST_PREFIXES` — treat this list as a security
boundary, not a convenience list.

## Existing masking/transport guarantees (unchanged, already enforced)

`createPostHogClient.web.ts` already configures:

- `maskAllInputs: true`, wildcard `maskTextSelector`
- `blockSelector` for sensitive DOM regions
- No network request/response body capture
- `disable_session_recording: true` at init — `SessionReplayGate` is the
  **only** call site allowed to start recording

## Enablement checklist (raising the sample rate above 0)

Do **not** flip this without going through the checklist below. Default
stays `0` in every environment until explicitly signed off.

1. [x] Confirm the allowlist above still matches the current
       `apps/app/src/navigation/routes.ts` feature groups — no new
       sensitive route accidentally fell into an allowlisted prefix.
2. [x] Confirm masking config in `createPostHogClient.web.ts` still masks
       all text/inputs and blocks sensitive selectors (see
       `apps/app/src/__tests__/create-posthog-client.render.test.tsx`).
3. [x] Confirm dual-consent gating is intact
       (`sessionReplayPolicy.test.ts` + `session-replay-gate.render.test.tsx`
       green).
4. [x] Set `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE` in the **preview**
       Railway `@gogocash/mobile` environment to `0.05` (grant-maximize
       pass — see [`docs/posthog-grant-maximize.md`](./posthog-grant-maximize.md)).
       Production remains `0` / unset.
5. [ ] Soak in **preview** for at least one week; spot-check recordings for PII
       leakage on allowlisted routes only. Owner: founder / CTO.
6. [ ] Get explicit founder/CTO sign-off before setting the env var in
       production (staging/preview soak first).
7. [ ] If any privacy incident occurs, call `forceReplaySamplingOff()`
       from the incident-response path (or unset the env var and
       redeploy) — this takes effect for the remainder of the process
       immediately, without a route/consent bypass.
8. [x] Never exceed `0.1` — the constant clamps it, but treat this as a
       hard ceiling in review, not just a code guarantee. Preview is at
       `0.05`.

## Test receipts

- `apps/app/src/__tests__/sessionReplayPolicy.test.ts` — allowlist,
  sampling, env clamp, dual-consent gate, kill switch.
- `apps/app/src/__tests__/session-replay-gate.render.test.tsx` — React
  gate behavior against the posthog-js stub.
