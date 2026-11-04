---
type: Policy
title: MiniPay SIWE UX
description: Where the MiniPay SIWE flow lives on the client, and how partner deeplinks stay opaque.
tags: [audience:internal, identity, partner-program]
timestamp: 2026-07-28T00:00:00Z
---

# MiniPay SIWE UX

The MiniPay wallet integration is **web-only**: `apps/app/src/auth/minipaySiwe.ts`
returns immediately on native, and the customer web app is the only surface
that offers **Connect Wallet**. Native mobile stays Firebase/social only.
See [auth-providers](./auth-providers.md) for the full provider matrix.

## Where the client-side flow lives

Single client module: **`apps/app/src/auth/minipaySiwe.ts`**.

| Step | Function |
| --- | --- |
| Detect the MiniPay-injected `window.ethereum` | `isMiniPayRuntime` / `readMiniPayEthereumProvider` |
| Request wallet address | `requestMiniPayAccounts` (private) |
| `GET /auth/siwe-nonce?address=…` | `fetchSiweNonce` (private) |
| Build the EIP-4361 message with live host/origin | `buildMiniPaySiweMessage` |
| `personal_sign` via the injected provider | `personalSign` (private) |
| `POST /auth/minipay-siwe` and persist the session | `exchangeMiniPaySiweAuth` |
| Interactive sign-in for the auth screen button | `signInWithMiniPaySiwe` |
| Fire-and-forget auto-login from `app/_layout.tsx` | `startMiniPaySiweAutoLogin` |

**Do not fork the SIWE message shape.** The API pins domain, chain, nonce, and
issued-at fields (`SIWE_EXPECTED_DOMAIN`); another client module producing a
different message would fail server verification.

## Return URLs stay ours

`readSiweDomainAndUri` uses the live `window.location.host` and `origin`, so
each customer surface signs with **its own** origin — never a hardcoded one.
For production that resolves to `app.gogocash.co`; preview resolves to
`preview.gogocash.co`. The former `beta.gogocash.co` entrance redirects before
the client signs, while the API temporarily accepts its domain only for
in-flight compatibility. Never generate a new SIWE message on the beta host,
and never write a bare `gogocash.app` domain into any SIWE URI — that domain is
not ours and would fail domain binding.

## Partner deeplinks are opaque

The quest-task catalog does **not** carry partner URLs. Both the catalog and
partner registry emit `deeplink_key` / `partner_key` slugs, and the customer
app resolves them locally through the fail-closed whitelist in
`apps/app/src/partner/partnerDeeplinkMap.ts`. An unknown key resolves to
`null`; the caller MUST refuse to navigate.

The reason lives here rather than in a comment: if a registry row is ever
compromised, an opaque key gives the attacker nothing — they cannot inject
an arbitrary URL into the client. This is the same fail-closed posture as
`apps/app/src/api/safeHttpUrl.ts` (rejects Android intent scheme, credentials,
non-http[s]) and part of pillar 1 in
[security-baseline](../practice/security-baseline.md).

## Click ≠ mint

A customer clicking a `partner_action` quest task **does not** complete the
task. Only a matching `POST /partner/v1/events` from the partner S2S seam mints
points against that task. The admin quest editor
(`apps/admin/src/components/quest/QuestTaskPartnerActionFields.tsx`) surfaces
this rule at edit time so a business admin cannot enable a partner task
without knowing that the partner has to emit the event.

Click telemetry (`fireQuestTaskClicked`) still fires for measurement — routed
to `POST /point/quest-tasks/events` with `task_type = "partner_action"` — but
this endpoint records views/clicks only and never touches the money path. See
`apps/app/src/api/questTaskAnalytics.ts`.

## Link and unlink (SIWE-bound)

An authenticated member can attach a MiniPay wallet to an existing account
without going through the sign-in flow, and can later detach it. Both routes
live on `AuthController` and are guarded by `FirebaseAuthGuard` +
`RateLimitGuard`:

| Route | Purpose |
| --- | --- |
| `POST /auth/identities/minipay/link` | Verify a fresh SIWE proof (same message shape as sign-in), then insert a row in `user_identities` and mirror `User.address`. |
| `DELETE /auth/identities/minipay` | Release every active MiniPay `user_identities` row of the member and clear `User.address` (503, column kept, when a release fails). |

The link route accepts the same `MiniPaySiweDto` fields as sign-in **minus**
`age_attested` and `referral_id` (see `MiniPaySiweLinkDto`) — those only make
sense during account creation. It refuses with `PARTNER_IDENTITY_TAKEN` when
the wallet is already the active identity for a different member, and is
idempotent when the caller already owns the wallet.

The unlink route runs `evaluateMiniPayUnlink` from `social-link-policy.ts`
before touching state. Two refusal codes matter:

- `PARTNER_UNLINK_PRIMARY_METHOD` (409): the account signs in as
 `id_firebase = "minipay:<addr>"`, its main login. MiniPay sign-in finds the
 account by that value and unlinking never changes it, so the wallet would
 keep signing in after an "unlink" (#4617). It is refused even when another
 sign-in method exists, and whatever `User.address` and `user_identities`
 say. A member who needs it removed asks support.
- `PARTNER_UNLINK_NOT_LINKED` (400): any other account with no active
 MiniPay row in `user_identities` and no wallet on the profile.

Neither code is in `AUTH_FLOW_ERROR_CODES`, so a client gets the status and
the message only. No app screen calls the link or unlink route yet.

When the unlink is allowed it releases every active MiniPay row the member
holds in `user_identities`, found by account rather than by `User.address`
(a Firebase sign-in blanks that column, and linking a second wallet from
Profile overwrites it while the first row stays active), then clears the
column (#4617). If reading or releasing a row fails it answers 503 with no
code and leaves the column, so it never says "unlinked" while a wallet still
signs in; a retry releases what is left.

Partner providers (`minipay`, and any future partner-linked identity) are
deliberately **not** in `LINKABLE_SOCIAL_PROVIDERS` — that constant is the
`can_sign_in` list for social identities. Partner linking uses its own
SIWE-verified path so the same generic `POST /auth/link-social` machinery
cannot be repurposed to bind a wallet without SIWE.

## Prove it's you (#3670 slice 2c)

While `PHONE_ADD_STEP_UP_ENABLED` or `ADD_SIGN_IN_STEP_UP_ENABLED` is on, a
member whose main login is a MiniPay wallet (`id_firebase =
"minipay:<addr>"`) can prove it is them before adding a phone or a sign-in
method with a fresh SIWE signature by that wallet:

1. `POST /auth/reauth/minipay-nonce` (session) stores a nonce in the same
   `siwenonces` collection, bound to the member, that wallet and one add
   `purpose`, for five minutes.
2. The client signs the usual message shape with that nonce.
3. `POST /auth/reauth/add-phone` or `POST /auth/reauth/add-sign-in` takes
   `minipay: { message, signature }`, runs the sign-in checks, and spends
   the nonce.

MiniPay sign-in and linking never consume a nonce that has a `purpose`, and
the proof never consumes a sign-in nonce. A wallet linked from Profile never
counts.

## user_identities read canary

`user_identities` starts as a passive mirror written by every MiniPay sign-in
and link, with the `User.id_firebase` / `User.address` columns still
authoritative for reads. The switchover is gated by an exact-string env flag:

```
USER_IDENTITIES_READ_PRIMARY=true # only 'true' is ON; anything else is OFF
```

When ON, `signInMiniPaySiwe` resolves the current owner of a wallet via
`UserIdentityService.findByProviderExternal('minipay', address)` FIRST, and
only falls back to the synthetic `id_firebase = "minipay:<addr>"` lookup if
the registry row is missing. Writes stay dual either way — `User.address`
and `User.id_firebase` are still populated by the sign-in and link paths, so
the fallback works throughout the rollout.

An account found either way is refused before anything is written to it
when it is disabled or erased (`disabled` or `anonymized_at`, #4644), with
the same 401 as before. Account erasure deletes every `user_identities` row
of the member, active and released, before it anonymizes the account, so an
erased member's wallet finds no account and can register again. Before
turning the canary on, run the #4644 read-only count: a row that an erasure
made before that fix left active still sends its wallet to the erased
account, including a member who registered again with that wallet while the
canary was off.

**Fast revert:** unset the variable (or set it to anything other than
`'true'`) and restart the API service. Because writes stayed dual, the
columns are still coherent and no reconciliation is required. This is the
same fail-closed shape as `assertMiniPayEnabled` — a canary that quietly
treats an empty string as "on" would let a misconfigured Railway service
silently flip the primary read path.

The canary lives in `apps/api/src/common/identity-read-flip.ts`
(`isUserIdentitiesReadPrimary`).

## Payout wallet (#4655)

`POST /withdraw/signature` signs a payout authorization only for the wallet
the account signs in with: `id_firebase` is `minipay:<wallet>`, and
`User.address` still names that wallet (`apps/api/src/withdraw/payout-wallet.ts`).
Any other case gets the usual 403. A wallet linked from Profile is never paid
there: the link proves that whoever linked it controls the wallet, not that
the account owner asked for it, and while `ADD_SIGN_IN_STEP_UP_ENABLED` is off
linking needs only a session.

No unproven request body writes `User.address`. `PUT /user/profile` and
`PATCH /user/:id` drop it, and `POST /auth/log-in` and `POST /auth/register`
ignore an `address` in the body (a Firebase sign-in still clears the column).
MiniPay sign-in and linking set it; unlinking and erasure clear it.

`POST /withdraw/request-manual` follows the same rule for a MiniPay sign-up
(#4661): another wallet is refused while `ADD_SIGN_IN_STEP_UP_ENABLED` is
off; while it is on, it needs a `payout_wallet` proof and waits 72 hours
before an admin can mark it paid. An account that does not sign in with a
MiniPay wallet keeps the paste-any-wallet lane, flagged to the admin.

## Related

[auth-providers](./auth-providers.md),
[token-precedence](./token-precedence.md),
[guard-ordering](./guard-ordering.md),
[security-baseline](../practice/security-baseline.md)
