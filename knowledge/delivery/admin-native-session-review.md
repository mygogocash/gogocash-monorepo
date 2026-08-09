---
type: Policy
title: Security review packet — native admin session
description: What the native admin session does, what enabling it now exposes (eight write screens including wallet credits), and the findings a reviewer should decide on before ADMIN_NATIVE_SESSION_ENABLED is ever set.
tags: [audience:internal, delivery, security]
timestamp: 2026-08-09T00:00:00Z
---

# Security review packet — native admin session

**The decision requested:** may `ADMIN_NATIVE_SESSION_ENABLED=true` be set on
preview? Nothing here asks about production.

**Disclosure:** both endpoints were written and merged by Claude on 2026-08-09
with no second reviewer — and so was everything in "What else shipped
unreviewed" below, on the same day. This packet is the input to that missing
review, not a substitute for it. The reasoning here is the author's own and is
exactly what needs checking.

**Read this alongside the diff, not instead of it.** The packet was written
mid-day and the surface grew after it; the corrected blast-radius section says
where.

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

> **CORRECTED 2026-08-09.** This section previously read "the exposure is
> read-only admin screens". That was true when written and is now **false**. The
> mobile-mutation decision landed the same day and eight write screens shipped
> behind this flag. A decision document that understates its own blast radius is
> worse than no document, so the original wording is recorded here rather than
> quietly replaced.

Setting `ADMIN_NATIVE_SESSION_ENABLED=true` on preview enables sign-in to an app
that can, on preview data:

| screen                              | what a signed-in operator can do                  |
| ----------------------------------- | ------------------------------------------------- |
| `/withdraw/[id]`                    | approve or reject cashback — **credits a wallet** |
| `/points`, `/reward`                | mint balance for a named user                     |
| `/fee`                              | change withdrawal fees **for every user**         |
| `/brands/pending/[id]`              | publish an offer to customers                     |
| `/banner`, `/banner/all-brand-page` | take banner slots up or down                      |
| `/banner/modal-popups`              | replace-set save that deletes popups              |

Approval actions require `approver` or above, enforced server-side and now also
reflected in the UI. The eight money-path READ screens remain unreachable —
`resolveScreenTarget` sends them to web while `PARALLEL_RUN_APPROVALS` is empty —
but that list never governed the write screens above.

Accepting the flag means accepting F1 for a preview-sized blast radius **that now
includes ledger-moving writes**.

## What else shipped unreviewed on 2026-08-09

Everything below was written and merged by Claude in one day with no second
reviewer. It is listed so a review covers what exists rather than what this
packet originally described:

- **Confirmed-write substrate** — no write runs without a confirmation naming a
  specific effect; generic prompts are refused at request time; double-tap is
  guarded by a ref; no optimistic state on the money path.
- **Refresh-token reuse detection** — built, **off by default**
  (`ADMIN_REFRESH_REUSE_DETECTION_ENABLED`), closes F1 when enabled.
- **Route gate + shared session** — every product route requires a session;
  sessions restore from the keychain on launch; one session instance is shared,
  after a bug where sign-in updated a different copy than the gate read.
- **Role gating** — approve/reject render only for `approver` and above.
- **Sign-out clears the React Query cache** — previously the next operator on a
  shared device saw the previous one's cached figures.
- **Write-failure certainty** — a failed write now states whether it definitely
  did not happen or _may_ have been applied, because the previous generic
  message invited a retry that double-credits.

A reviewer should treat this list, not this packet's original scope, as the
surface under review.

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
