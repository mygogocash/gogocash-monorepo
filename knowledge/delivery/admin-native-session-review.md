---
type: Policy
title: Security review packet — native admin session
description: What POST /admin/session/native/login and /native/refresh do, what changes versus the web flow, and the findings a reviewer should decide on before ADMIN_NATIVE_SESSION_ENABLED is ever set.
tags: [audience:internal, delivery, security]
timestamp: 2026-08-09T00:00:00Z
---

# Security review packet — native admin session

**The decision requested:** may `ADMIN_NATIVE_SESSION_ENABLED=true` be set on
preview? Nothing here asks about production.

**Disclosure:** both endpoints were written and merged by Claude on 2026-08-09
with no second reviewer. This packet is the input to that missing review, not a
substitute for it. The reasoning below is the author's own and is exactly what
needs checking.

Kill switch: [kill-switches](./kill-switches.md). Both routes return **404**
unless the variable equals the literal `true`.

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

Every line below is a passing test in
`apps/api/src/admin/session/admin-native-session.spec.ts` (17 cases):

- 404 when disabled, **without validating credentials** — a disabled route is
  not a password oracle.
- Enabled only on the exact string `true`; near-miss values stay off.
- Returns `issueTokens().accessToken` (15 min), **never** `login()`'s own 7-day
  body token. `result.token` is deliberately discarded.
- `rememberMe` is absent from `AdminNativeLoginDto` by design, so native can
  never mint the 30-day refresh window.
- Returns identity fields only, not the whole admin row.
- No `Set-Cookie` on either route.
- Refresh reuses the shared `AdminSessionService.refresh`, so rotation and
  revocation are identical to web — not a parallel implementation.

Also verified while writing this packet:

- Login returns `Invalid email or password` for both unknown-email and
  wrong-password, so it is not an account-enumeration oracle.
- Every `refresh` failure raises one generic `UnauthorizedException`; the caller
  cannot tell malformed from expired from revoked.
- `typ: 'admin_refresh'` prevents an access token being traded up for a session.
- `session_version` mismatch rejects, so "sign out everywhere" is immediate.

## Findings

### F1 — No refresh-token reuse detection (material, and native is where it bites)

Rotation is unconditional, but **no server-side record of issued or spent
tokens exists**. `issueTokens` mints a `jti`, and its own comment concedes the
point: it is "the value any future reuse detection has to store."

So a leaked refresh token stays valid for its full **7 days** and can be used in
parallel with the legitimate one. Both parties rotate their own chains; neither
is invalidated, and nothing raises an alarm.

On web this is mitigated by depth — httpOnly, path-scoped, origin-gated, so
exfiltration takes more than XSS. **On native the token sits on hardware that
gets lost, stolen, backed up, and sometimes rooted.** That is the risk delta of
this change, and it is the finding I would raise if reviewing someone else's PR.

**Status: a fix exists, off by default.**
`ADMIN_REFRESH_REUSE_DETECTION_ENABLED=true` tracks each session as a chain and
revokes it when an already-rotated token is presented. It is **not** enabled
anywhere, and enabling it is a separate decision from this one — it puts a
database read in the auth path, so it wants preview and someone watching.
Tokens minted while it is off are adopted on their next rotation, so flipping it
signs nobody out; if the chain store is unreachable the API answers 503, never
401, so a Mongo wobble cannot force a fleet-wide sign-in.

Without it, the only mitigation is bumping `session_version` to sign out
everywhere — which works, but only once you already know about the compromise,
and knowing is exactly what detection provides.

### F2 — Revocation is all-or-nothing

`session_version` is the only revocation lever and it is per-admin. An operator
who loses one phone can only be signed out of **every** session, web included.
An operational limitation rather than a vulnerability, but it is the procedure
someone will follow at a bad moment, so it should be a known one.

### F3 — Timing side channel on login (low, pre-existing, not native-specific)

`bcrypt.compare` runs only when the email matches an account, so response time
distinguishes unknown-email from wrong-password even though the message does
not. This is equally true of the existing `POST /admin/login`; the native route
neither adds nor worsens it. Listed so it is not mistaken for something this
change introduced.

## If the answer is yes

Setting `ADMIN_NATIVE_SESSION_ENABLED=true` on preview enables sign-in for an
Expo app that **cannot reach any money-path screen**: `resolveScreenTarget`
routes every money-path route to web unless `PARALLEL_RUN_APPROVALS` names it,
and that list is empty. The exposure is read-only admin screens.

Accepting the flag means accepting F1 for a preview-sized blast radius.

## What would change the answer

- **Production.** Do not carry this decision forward. F1 deserves reuse
  detection before an admin refresh token lives on a phone against production
  data.
- **Any mutation shipping to native.** The mobile-mutation decision is
  separate and downstream of this one.

## Related

- [admin-session-origin](./admin-session-origin.md) — why the cookie route's
  origin gate exists and must stay
- [kill-switches](./kill-switches.md) — the flag
- `docs/admin-expo-migration-plan.md` — amendment 2 records that this was not in
  the original plan
