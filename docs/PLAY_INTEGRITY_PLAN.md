# Play Integrity API — withdraw fraud protection

Status: **implemented, default off.** The API module, the Android native
module and the app wiring are in the tree. `PLAY_INTEGRITY_MODE` is unset on
every Railway service, so the guard returns immediately and the challenge
route answers `{ enabled: false }`.

Waiting on, in order:

1. **Founder Phase 0** — the decoding service account (runbook below). The
   Play Console ↔ Cloud project link is done, and every Play Console response
   has been on since 2026-10-20.
2. **App `1.0.10` on the Play production track.** The native module cannot
   ship over the air; a `1.0.9` binary never sends a token.
3. **Shadow rollout** on `gogocash-api`, then an enforce decision.

Concept summary for agents: [knowledge/identity/play-integrity.md](../knowledge/identity/play-integrity.md).
Emergency brake: [knowledge/delivery/kill-switches.md](../knowledge/delivery/kill-switches.md).

## Why

GoGoCash pays cashback out to PromptPay and Thai bank accounts. A valid
Firebase session alone does not show that a request came from our app. Play
Integrity adds a per-request attestation from Google Play: the call came from
our unmodified binary, installed from Play, on a genuine Android device. The
server decodes and checks the verdict, so the client cannot fake it.

## Architecture (as shipped)

- **Raw Play Integrity, classic requests, server nonce, server-side decode.**
  Not Firebase App Check: App Check yields a yes/no attestation, while the raw
  verdict carries the device, app, licence and optional environment fields a
  payout-risk policy needs.
- **Classic, not standard, requests** for v1: the protected actions are
  discrete money actions, each gets its own nonce, and volume is far below the
  default quota.
- **Decode** through `playintegrity.googleapis.com` `decodeIntegrityToken`
  using the `googleapis` package already in `apps/api` (`^181`). No new API
  runtime dependency. googleapis sets no timeout and never retries this POST,
  so the decoder passes an explicit timeout.
- **App library** `com.google.android.play:integrity:1.6.0` in the local Expo
  module `apps/app/modules/play-integrity`. No permissions, no manifest
  components.

### API surface (`apps/api/src/play-integrity/`)

`POST /play-integrity/challenge` — `FirebaseAuthGuard`, `TermsAcceptanceGuard`,
`RateLimitGuard` (10 per minute per signed-in member, and 60 per minute per
client address so members behind one carrier NAT do not share a small budget;
shared Mongo store). Body: `action` (one of the actions below) and an optional
`idempotency_key`.

- Mode off: `{ enabled: false }`.
- Otherwise: `{ enabled: true, nonce, expires_at }`, plus
  `cloud_project_number` when `PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` is set.
- The nonce is 32 random bytes, base64url (43 characters), valid for 5
  minutes and single use. Only its SHA-256 hash is stored.

`PlayIntegrityGuard` runs **last** on seven money routes, after Firebase auth
and terms (and the rate limit where one exists). Each route declares its
action with `@PlayIntegrityAction`:

| Route | Action | Android app sends a token |
| --- | --- | --- |
| `POST /withdraw/bank-transfer` | `withdraw.bank_transfer` | Yes |
| `POST /withdraw/methods` | `withdraw.method_create` | Yes |
| `PATCH /withdraw/methods/:id` | `withdraw.method_update` | Yes |
| `PATCH /withdraw/payout-details` | `withdraw.payout_details` | Yes |
| `POST /withdraw` | `withdraw.create` | No (no app caller) |
| `POST /withdraw/signature` | `withdraw.signature` | No (no app caller) |
| `POST /withdraw/request-manual` | `withdraw.manual` (`tokenOptional`) | Yes on native Android (stablecoin markets); never from the MiniPay web client, so `require` does not demand a token here |

Request headers, sent by the Android app only: `X-Play-Integrity-Token`,
`X-Play-Integrity-Nonce`, and `X-Play-Integrity-Error` (the numeric client
error code when no token could be obtained). They are deliberately not in the
web CORS allow-list.

A nonce is bound to the member, the action and, when the challenge carried
one, the request's `Idempotency-Key`. It is consumed atomically before Google
is called, so an unknown, reused or expired nonce never costs a decode.

### Modes (`PLAY_INTEGRITY_MODE`, read per request)

| Value | Challenge route | Guard |
| --- | --- | --- |
| unset, empty, `off` | `{ enabled: false }` | Allows at once. No database, no Google |
| `shadow` | Issues nonces | Verifies and records. Never blocks: a bad verdict, a missing token and a Google outage are all allowed |
| `enforce` | Issues nonces | A presented token that fails a hard check → 403 `PLAY_INTEGRITY_FAILED`. No token → allowed, recorded as `missing`. Google outage → allowed, recorded as `outage` |
| `require` | Issues nonces | As `enforce`, plus: no token → 403 `PLAY_INTEGRITY_REQUIRED` (except `tokenOptional` routes); Google outage → 503 `PLAY_INTEGRITY_UNAVAILABLE` |
| anything else | Issues nonces | Treated as `shadow`; the boot line says `config=unrecognized` |

The API boot log prints `play-integrity mode=<m> config=unset|empty|known|unrecognized decoder=configured|unconfigured`
and `play-integrity block-signals=<list> unrecognized=<n>`. A blocking mode
with no usable service-account key logs an error line; it does not stop the
boot.

**There is no platform header.** The API cannot tell an old Android build
from web, iOS, LINE or MiniPay: none of them send a token. That is why
`enforce` allows tokenless requests, and why `require` (which refuses them on
six routes, web and iOS included) is a **founder decision**, not a rollout
step. It needs a platform signal or a minimum-version gate first.

### Verdict policy (`play-integrity-verdict.ts`, pure and unit-tested)

Hard reasons (block in `enforce` and `require`): nonce mismatch, package
mismatch, timestamp outside the window, app not `PLAY_RECOGNIZED`, signing
certificate mismatch, `UNLICENSED`, no `MEETS_DEVICE_INTEGRITY`
(`MEETS_VIRTUAL_INTEGRITY` and basic integrity alone never pass), testing
response, and the guard's own nonce and token format checks.

Risk signals (recorded; block only when named in `PLAY_INTEGRITY_BLOCK_SIGNALS`):
licensing unevaluated, Play Protect risk levels and "off", app access risk
(controlling or capturing apps), elevated or high recent device activity.
Overlay apps and missing strong integrity are record-only.

Unknown enum values and new fields are tolerated and never count as a pass.
This matters because **Play Console response changes take effect in
production immediately.**

The signing-certificate check defaults to the Play App Signing certificate
published in `apps/app/public/.well-known/assetlinks.json`.
`PLAY_INTEGRITY_CERT_SHA256` overrides it. Confirm `signals.cert_match: true`
on the first real verdicts before enforcing.

### Remediation dialogs

A 403 `PLAY_INTEGRITY_FAILED` may carry one `remediation`: `GET_LICENSED`,
`GET_INTEGRITY`, `CLOSE_ALL_ACCESS_RISK`, `CLOSE_UNKNOWN_ACCESS_RISK` or
`GET_STRONG_INTEGRITY`. The app maps it to Google's dialog type code and shows
it with `IntegrityManager.showDialog` (the 1.5.0+ API, once per response). A
`PLAY_INTEGRITY_REQUIRED` after a remediable client error shows the
`GET_INTEGRITY` dialog. Error copy is plain language in English, Thai and
Vietnamese.

### Latency

Google describes classic requests as taking "a few seconds", most under 10
seconds. The app waits up to 5 seconds for the challenge and 12 seconds for
the token, retries once after 1 second for Google's retryable client codes,
and keeps the existing busy state for the whole wait. The server decode
timeout is `PLAY_INTEGRITY_DECODE_TIMEOUT_MS` (default 5000, clamped to
1000–15000). Any client failure degrades to "no token"; the server mode
decides what that means.

### Storage and privacy

| Collection | Holds | Lifetime |
| --- | --- | --- |
| `play_integrity_challenges` | Nonce hash, member, action, optional idempotency key, status | TTL at expiry (5 minutes) |
| `play_integrity_verdicts` | Member, action, mode, outcome, blocked, reasons, risk signals, remediation, client error code, decode time, and Google's labels (app recognition, version code, certificate match yes/no, device labels, activity level, SDK version, licensing, Play Protect, app access categories, location-spoofing categories when Google sends them) | **90 days** (TTL) |

Never stored or logged: the token, the nonce, certificate digests, the raw
payload, or any device identifier. Google's Play Integrity terms forbid using
the API to fingerprint or track users or devices, so verdicts are never joined
into a device ID. Both collections are erased with the account
(`purgeDueAccountDeletions`) and included in the PDPA data export. The log
line is `{ event: 'play_integrity_verdict', action, outcome, reasons, mode, user_ref }`
with a masked member reference.

Data safety answers: [apps/app/store/play/DATA_SAFETY.md](../apps/app/store/play/DATA_SAFETY.md)
("Play Integrity" section).

### Which builds pass

Mode is per Railway service, and build profiles do not line up with
environments:

- Sideloaded builds are never Play-recognized and record
  `APP_NOT_PLAY_RECOGNIZED` (and usually `CERT_MISMATCH`):
  - `production-gototrack` (EAS internal distribution) and
    `production-push-internal` (no submit track) talk to `api.gogocash.co`.
  - `preview`, `gototrack` and `development` (EAS internal distribution APKs)
    talk to `api-preview.gogocash.co`.
- Play-track builds that reach **preview**: `closedtest` (alpha) and
  `staging-gogopass` (internal track) talk to `api-preview.gogocash.co`.
- Play-track builds that reach **production**: `production` (production
  track), `production-closed` (alpha) and `production-gogopass`.

Under `enforce`, anyone testing money actions on production with a sideloaded
build is refused. Move testers to `production` or `production-closed` first.

## Rollout runbook

### Phase 0 — Play Console and Google Cloud (founder)

1. **Play Console → Test and release → App integrity → Play Integrity API.**
   The Cloud project link is done. Linking enables the Play Integrity API in
   that project.
2. **Responses → Change responses.** Done on 2026-10-20. Every response the
   API consumes is on: app licensing, application integrity, device integrity
   with the optional `MEETS_BASIC_INTEGRITY` and `MEETS_STRONG_INTEGRITY`
   labels, recent device activity, device attributes, Play Protect status and
   app access risk. Without the optional labels every verdict would record
   `STRONG_INTEGRITY_MISSING`, so keep them on.
   - App access risk is declared as **Installed apps: No** and **Other
     actions: No** in the Data safety kit (Play Integrity section).
   - Do not opt in to any other response (for example a future
     location-spoofing verdict or device recall) until the Data safety kit
     has been re-derived for it.
3. **Testing responses** (same page): set fixed verdicts for licence-tester
   accounts to exercise the pipeline. Verdict rows then show
   `is_testing_response: true` and reason `TESTING_RESPONSE`. They are
   recorded in shadow and refused in `enforce`, so remove tester overrides
   before enforcing.
4. **Google Cloud, in the linked project:** create a dedicated service
   account for decoding. No project IAM role is needed; the API authorizes
   with the `https://www.googleapis.com/auth/playintegrity` scope. Create one
   JSON key and keep it out of the repo, chat and tickets.

### Phase 1 — Railway, `gogocash-api` only

Set these by hand in the Railway dashboard on the **`gogocash-api`** service.
`scripts/railway-apply-secrets.sh` does not manage them. Leave
`gogocash-api-preview` unset (off).

| Variable | Value |
| --- | --- |
| `PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON` | The service-account key as single-line JSON (secret) |
| `PLAY_INTEGRITY_GCP_PROJECT_ID` | The linked project's ID; the key's `project_id` must match |
| `PLAY_INTEGRITY_MODE` | `shadow` (only after `1.0.10` is live on the production track) |
| `PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` | Leave unset; Play-distributed apps use the linked project |
| `PLAY_INTEGRITY_CERT_SHA256` | Leave unset unless the first verdicts show `cert_match: false`. Paste the SHA-256 from Play Console → App integrity → App signing as shown (hex with colons) or as base64url; the startup line `play-integrity cert-digests=<n> invalid=<m>` confirms it parsed |
| `PLAY_INTEGRITY_BLOCK_SIGNALS` | Leave unset during shadow |
| `PLAY_INTEGRITY_DECODE_TIMEOUT_MS` | Leave unset (5000) |

After the redeploy, the boot log must say
`play-integrity mode=shadow config=known decoder=configured`.

### Phase 2 — Shadow review (1–2 weeks)

Run read-only against the production database. Adjust the start date.

```js
// Outcome by action
db.play_integrity_verdicts.aggregate([
  { $match: { createdAt: { $gte: ISODate('2026-10-01') } } },
  { $group: { _id: { action: '$action', outcome: '$outcome' }, n: { $sum: 1 } } },
  { $sort: { '_id.action': 1, n: -1 } },
]);

// Why verdicts fail
db.play_integrity_verdicts.aggregate([
  { $match: { outcome: 'fail', createdAt: { $gte: ISODate('2026-10-01') } } },
  { $unwind: '$reasons' },
  { $group: { _id: '$reasons', n: { $sum: 1 }, members: { $addToSet: '$user_id' } } },
  { $project: { n: 1, members: { $size: '$members' } } },
  { $sort: { n: -1 } },
]);

// Risk signals that would block if listed in PLAY_INTEGRITY_BLOCK_SIGNALS
db.play_integrity_verdicts.aggregate([
  { $match: { createdAt: { $gte: ISODate('2026-10-01') } } },
  { $unwind: '$risk_signals' },
  { $group: { _id: '$risk_signals', n: { $sum: 1 } } },
  { $sort: { n: -1 } },
]);

// Tokenless attempts and client error codes
db.play_integrity_verdicts.aggregate([
  { $match: { outcome: 'missing', createdAt: { $gte: ISODate('2026-10-01') } } },
  { $group: { _id: { action: '$action', code: '$client_error_code' }, n: { $sum: 1 } } },
  { $sort: { n: -1 } },
]);

// Certificate check and decode latency (MongoDB 7.0+ for $percentile)
db.play_integrity_verdicts.aggregate([
  { $match: { decode_ms: { $exists: true }, createdAt: { $gte: ISODate('2026-10-01') } } },
  { $group: {
      _id: '$signals.cert_match',
      n: { $sum: 1 },
      decode: { $percentile: { input: '$decode_ms', p: [0.5, 0.95, 0.99], method: 'approximate' } },
  } },
]);
```

Railway logs carry the same data as `play_integrity_verdict` events for
live tailing.

### Phase 3 — `enforce` (founder Gate 1)

Flip `PLAY_INTEGRITY_MODE=enforce` on `gogocash-api` only when all hold:

- At least one week of shadow on `1.0.10` production-track traffic, with
  pass verdicts on every action the app sends.
- `signals.cert_match` is `true` on real Play-installed verdicts.
- Every `fail` reason seen on members is explained, and the share of members
  who would be refused is small enough to handle through support.
- `outage` is rare and decode p95 sits well inside the timeout.
- No tester overrides remain, and testers use Play-track builds.
- `PLAY_INTEGRITY_BLOCK_SIGNALS` is chosen from the shadow risk-signal data
  (empty is a valid choice).

Rollback: set `PLAY_INTEGRITY_MODE=shadow` or `off` and redeploy. No data
migration is involved.

### `require` — not a rollout step

`require` refuses every tokenless request on six money routes, including web,
iOS and older Android builds. Do not use it until the founder decides the
tokenless policy and a platform or minimum-version signal exists.

## Out of scope for v1

- iOS (App Attest is the analog; separate plan).
- Standard (session) requests and device recall.
- Play Console "store listing device checks" (separate switch; wait for
  shadow data first).
- Showing verdicts in admin withdrawal review.
