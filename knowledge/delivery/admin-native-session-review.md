---
type: Policy
title: Security review packet — native admin session
description: Expo admin client deleted 2026-10-07. Remaining API native-session kill switches stay fail-closed; this packet is that contract, not a live client.
tags: [audience:internal, delivery, security]
timestamp: 2026-10-07T00:00:00Z
---

# Security review packet — native admin session

> **2026-10-07:** the Expo admin client `apps/admin-native` is deleted. Next.js
> `apps/admin` is the only admin. This packet remains the contract for the
> **API** native-session and native-write kill switches, which still ship in
> `gogocash-api` and stay fail-closed. Retiring those endpoints is a separate
> security-reviewed change; do not enable `ADMIN_NATIVE_*` flags.

**Issue #1652 review result (2026-08-09):** the code boundary is now suitable
for a preview build with native writes still disabled. This is not production
approval and it is not device acceptance. The reviewed fixes must first be
deployed to preview; the reward-idempotency index and historical merchant-order
claims must be applied and verified there; then a signed standalone build must
be installed and exercised on a registered device.

The live preview configuration was observed with the old native-session and
refresh-reuse flags enabled while `ADMIN_NATIVE_WRITES_ENABLED` was unset. It
has no generation value because the deployed revision predates this patch. On
the new code that remains fail-closed (404); those old flags are configuration
evidence only—not proof that the fixes below are active.

Kill switch: [kill-switches](./kill-switches.md). Both routes return **404**
unless `ADMIN_NATIVE_SESSION_ENABLED` equals literal `true` **and**
`ADMIN_NATIVE_SESSION_GENERATION` is valid. Every native access request is also
pinned to that generation.

## What the endpoints are

|              | `POST /admin/session/native/login`                          | `POST /admin/session/native/refresh`      |
| ------------ | ----------------------------------------------------------- | ----------------------------------------- |
| Auth         | email + password, same `UserAdminService.login` path as web | refresh token in the **body**             |
| Returns      | access + refresh token in the body                          | rotated access + refresh in the body      |
| Access TTL   | 15 min (`ADMIN_ACCESS_TTL`)                                 | 15 min                                    |
| Refresh TTL  | 7 days, always                                              | inherits the presented token's `remember` |
| Rate limit   | 5 / min                                                     | 20 / min                                  |
| `Set-Cookie` | structurally impossible — no `@Res()`                       | none                                      |

## What actually changes versus the web flow

Only one thing, and everything else follows from it: **the refresh token becomes
a value the client holds**, instead of an httpOnly cookie the browser holds.

Consequences the reviewer should weigh:

1. The credential now lives on a device that leaves the building.
2. `expo-secure-store` (Keychain / Keystore) is the store. `adminSessionStore.ts`
   **throws on web** rather than falling back to `localStorage`, so a web bundle
   fails loudly instead of silently degrading to a JS-readable admin token.
3. The admin storage key is `gogocash.admin.session.v1`, deliberately not the
   customer app's `gogocash.mobile.session.v1`.

## The one design decision worth arguing about

`admin-session-origin.ts` origin-gates the **cookie** refresh route. The native
route drops that gate. The claim that this is safe:

> The origin gate protects an **ambient** credential. A browser attaches the
> refresh cookie automatically, so without the gate any same-site script — the
> customer app, say — could call refresh with `credentials: 'include'` and read
> an admin token out of the response. The native route takes the token in the
> request body. Nothing is attached automatically, so a caller must already
> possess the token, and possessing it is already game over.

I believe this holds. **The reviewer's job is to disagree with it if it does
not.** The gate on the cookie route must stay regardless — these are two routes,
not one route with a flag.

## What is enforced, and what pins it

The focused API session suites pin the following contracts:

- 404 when disabled, **without validating credentials** — a disabled route is
  not a password oracle.
- Enabled only when the session flag is exact `true` and the generation is a
  valid 1–64 character value; either missing or malformed value stays off.
- Access and refresh tokens carry `session_generation`; stale generations are
  rejected on refresh and on every protected request.
- Returns `startSession().accessToken` (15 min), **never** `login()`'s own 7-day
  body token. `result.token` is deliberately discarded.
- `rememberMe` is absent from `AdminNativeLoginDto` by design, so native can
  never mint the 30-day refresh window.
- Returns identity fields only, not the whole admin row.
- No `Set-Cookie` on either route.
- Refresh reuses the shared `AdminSessionService.refresh`; native chains are
  always tracked even if staged web reuse detection is off.

Also verified while writing this packet:

- Login returns `Invalid email or password` for both unknown-email and
  wrong-password, so it is not an account-enumeration oracle.
- Credential failures raise one generic `UnauthorizedException`; session-store
  uncertainty raises 503 and does not destroy a valid stored credential.
- `typ: 'admin_refresh'` prevents an access token being traded up for a session.
- Signed `session_channel: 'web' | 'native'` binds refresh tokens to their owning
  endpoint and gives the authorization guard a server-verifiable client boundary.
- `session_version` mismatch rejects, so "sign out everywhere" is immediate.

## Findings

### F1 — Refresh replay race (material; fixed in source, deployment pending)

The first implementation had three gaps despite carrying a `jti`: an initial
login token was returned before a chain row existed, rotation used a
read/check/update sequence that allowed two concurrent successes, and failure
to persist reuse revocation could be reported as 401 while leaving the chain
live.

The reviewed implementation closes all three. Native login always persists the
initial chain before returning credentials. The staged web flag controls only
whether login persists its initial row before returning. A login issued while
that step is off still carries one stable signed chain ID, and its first refresh
atomically adopts the lineage regardless of the flag observed by that replica.
Rotation and stale-token revocation are one conditional Mongo update, so an
older rotation can only replay against the same row; neither a rolling enable
nor disable can create a sibling after logout. Store uncertainty is 503. Tokens
minted before stable chain binding must reauthenticate, because their separately
valid rotations cannot be grouped safely after the fact. Logout always writes a
revoked tombstone for a stable signed chain, even if the login-time flag is off.
Only a truly legacy chainless token falls back to incrementing
`session_version` and ending every admin session.

This remains deployment-pending: preview has the flag enabled, but its active
revision was not built from this review patch.

### F2 — Revocation scope depends on refresh-chain tracking

Native sessions and every stable-chain web session revoke one device lineage,
regardless of the login-time persistence flag. A first-token logout safely
upserts a revoked tombstone even when no live row existed yet. Only old tokens
from before stable chain binding fall back to the per-admin `session_version`
and sign out **every** web and native session. Incident response may always use
the same sign-out-everywhere lever.

The currently active NextAuth/BFF browser transport is also account-wide on
logout. Its 7/30-day Nest bearer lives inside a stateless encrypted NextAuth
cookie, so the UI first calls the authenticated `POST /admin/session/bff/logout`
route to increment `session_version`, and only then deletes local/NextAuth
state. A 401 proves the bearer is already unusable; network and 5xx uncertainty
retain the browser state for an honest retry.

### F3 — Timing side channel on login (low, pre-existing, not native-specific)

`bcrypt.compare` runs only when the email matches an account, so response time
distinguishes unknown-email from wrong-password even though the message does
not. This is equally true of the existing `POST /admin/login`; the native route
neither adds nor worsens it. Listed so it is not mistaken for something this
change introduced.

### F4 — First generation-aware rollout and rollback boundary

Tokens issued by the old revision carry no `typ`, `session_channel`, or
generation. Old web and native bearers are indistinguishable, so the new guard
rejects **all** untyped admin tokens, including reads; web operators must sign in
again once. That removes the steady-state ambiguity but not the mixed-revision
window: disable native session and writes on the old revision, drain at least
the 15-minute old native access TTL, deploy every replica while OFF, verify no
old replica serves, set a fresh generation while OFF, verify it everywhere, and
only then enable sessions. Old untyped web body bearers can live 7/30 days, but
new replicas reject them and require a web-admin re-login.

Do not roll back to an old auth revision until the maximum **30-day** remembered
web refresh TTL has elapsed: the old web/native refresh paths used the same
channel-agnostic verifier. If rollback cannot wait, bump the affected admins'
`session_version` values through the reviewed sign-out-everywhere process.
Never re-enable with the same native generation, which would revive
offline/copied tokens from that epoch.

## Effective preview exposure

`ADMIN_NATIVE_SESSION_ENABLED=true` does nothing without a valid fresh
generation. Once both agree, it enables typed native authentication only.
`AuthAdminGuard` reads the signed channel and generation on every protected
request and rejects untyped legacy bearers entirely. While
`ADMIN_NATIVE_WRITES_ENABLED` is unset, every unsafe native request is rejected
with 403 `ADMIN_NATIVE_WRITES_DISABLED`; calling the API directly cannot bypass
the client. Even with the global switch on, a handler capability must also exist
in route metadata, the committed source approval list, and the environment
allow-list. The committed approval list is currently empty.

The root `MigrationGate` is a separate fail-closed layer. It calls
`resolveMigrationGate` for every route and renders `WebFallbackScreen` for
non-parity screens and every money-path screen without a committed parallel-run
approval, even if a native route file exists. The current approval list is
empty, so no money-path screen resolves to native.

## Review disposition

Issue #1652 reviewed the surrounding surface rather than only the two session
controllers:

- **Confirmed-write substrate** — no write runs without a confirmation naming a
  specific effect; generic prompts are refused at request time; double-tap is
  guarded by a ref; no optimistic state on the money path.
- **Refresh-token reuse detection** — initial issuance, rotation, replay
  revocation, channel binding, and store-failure behavior are now covered.
- **Central route gate + shared session** — direct URL and deep-link entry use
  the same registry decision as the directory; blocked routes cannot bypass it.
- **Role gating** — approve/reject render only for `approver` and above.
- **Sign-out clears the React Query cache** — previously the next operator on a
  shared device saw the previous one's cached figures.
- **Write-failure certainty** — a failed write now states whether it definitely
  did not happen or _may_ have been applied, because the previous generic
  message invited a retry that double-credits.

- **Reward retry safety** — one stable idempotency key is reused for the same
  economic intent; the API persists reward + required audit in one transaction.
  The route returns 503 before any database work until the exact partial unique
  index is attested ready, and the reviewed admin ID must match the authenticated
  actor before the service runs, preventing cross-tab identity drift.
- **Browser auth boundary** — the direct-to-API prototype is hard-disabled even
  when its old public flag is set; browser traffic remains on the authenticated
  BFF. Visible BFF logout now revokes the embedded server bearer before deleting
  the NextAuth cookie, so replaying a copied pre-logout cookie fails the API's
  authoritative `session_version` check.
- **Manual conversion ownership** — intake remains 503 until historical
  merchant/order claims are audited, backfilled, and verified. Created
  Conversions is a read-only pending view; provider sync is not approval.
- **Remaining native parity blockers** — quest create/edit lack revision-flow
  parity, and points plus withdrawal-detail target API contracts that do not
  exist. Those four routes remain blocked and fall back to web.

## What would change the answer

- **Production.** Requires a new review based on the deployed immutable revision,
  applied indexes, physical-device evidence, and observed parallel runs.
- **Native writes.** Keep `ADMIN_NATIVE_WRITES_ENABLED` and
  `ADMIN_NATIVE_WRITE_CAPABILITIES` unset until the preview artifact and
  mutation-specific acceptance evidence exist. Enabling later also requires a
  reviewed entry in the source-owned approval list; it is currently empty.

## Related

- [admin-session-origin](./admin-session-origin.md) — why the cookie route's
  origin gate exists and must stay
- [kill-switches](./kill-switches.md) — the flag
- `docs/admin-expo-migration-plan.md` — amendment 2 records that this was not in
  the original plan
