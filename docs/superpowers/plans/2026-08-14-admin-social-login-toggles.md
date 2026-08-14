# Admin-controlled social login, per platform

## Status (2026-08-14)

| Slice | State |
| --- | --- |
| Shared contract + the 4.8 rule | shipped — #1815 |
| 1. Backend contract + the rail | shipped — #1823 |
| 2. Client consumption, fail-safe | shipped — #1824 |
| 3. Admin UI | shipped — #1825 |
| 4. Docs + rollout | this change |

**Slice 4 deviates from the plan below, deliberately: the collection is NOT
seeded.** The plan called for seeding today's values so enabling the feature
changed nothing on day one. Once absent-means-no-opinion was implemented, seeding
became both unnecessary and harmful — an empty collection is already a no-op, and
explicit rows would *freeze* today's values against future build changes. A later
release adding Sign in with Apple to Android would be silently overridden by a
seeded `apple: false`. The collection starts empty and gains a row only when an
operator makes a real decision, so the "seed check" in Verification below is
replaced by that guarantee being unit-tested (`readMatrix` returns `{}` for an
empty collection; the client treats `undefined` and `{}` as "keep compiled
defaults").

Remaining before the team uses the screen: nothing in code. The founder decides
when to announce it.

## Context

Today the provider matrix is compile-time: `apps/app/src/api/backendIntegrationScope.ts`
plus `EXPO_PUBLIC_*` env vars. Changing which providers a platform offers needs a
code change and, on native, a new build. The team wants to flip a provider on or
off per platform (iOS / Android / Web / MiniApp) from the admin panel.

Founder decision 2026-08-14: full matrix across all platforms, with the iOS
Guideline 4.8 rule enforced in code rather than by policy.

## The two things this design exists to prevent

**1. Re-creating the App Store violation.** Apple rejected submission
`64251591-0394-46a3-a9d5-10d3111b83bd` on 2026-08-13 under Guideline 4.8 because
iOS offered Google with no equivalent option. A toggle that lets an admin restore
that state is worse than the original bug: for a *live* app Apple can pull the
listing, not merely reject an update. **An admin must be physically unable to save
"any third-party provider on, Apple off" for iOS.** Enforce it in the API (reject
the write) *and* in the client resolver (ignore an illegal combination if one ever
reaches a device). Defence in depth, because the two run on different release
cycles and a stale client must not be able to violate the rule.

**2. Toggling on a provider the binary cannot honour.** A remote toggle can only
narrow what a build already does — it cannot add capability:

| Provider | Native reality |
| --- | --- |
| Apple | Needs `expo-apple-authentication`; only in builds ≥ `0.8.0` |
| Google | Needs the native module **and** client ids baked at build time |
| Facebook | Native credential reaches Firebase as a web method and always fails |
| LINE / Telegram | Browser-only OAuth/widget flows; cannot complete natively |

A toggle that surfaces a button which then fails is a 2.1 App Completeness
rejection on iOS and a support ticket everywhere else. So the matrix is not a free
grid: **the client declares what it supports, and the toggle can only choose among
those.** The admin UI must render unsupported cells as "not supported on this
platform" with the reason, never as an off switch someone can flip.

## Design

### Source of truth

New Mongo collection `auth_provider_availability`, one document per
`(platform, provider)`:

```
platform:   "ios" | "android" | "web" | "miniapp"
provider:   "apple" | "google" | "facebook" | "line" | "telegram"
enabled:    boolean
updated_at: Date
updated_by: admin user id
```

Model the module on the existing `search-config` admin surface, and gate writes
with the existing `apps/api/src/admin/admin-native-write-capability.ts` pattern
rather than inventing a second authorization mechanism.

### Endpoints

- `GET /auth/provider-availability` — public, unauthenticated, cacheable. The app
  and web read this at startup.
- `GET /admin/auth-provider-availability` — admin read, full matrix.
- `PATCH /admin/auth-provider-availability` — admin write, capability-gated,
  **validates the iOS rule and returns 409 on violation** with a message naming
  the rule. Writes an audit row (who, when, before, after).

### Client behaviour — fail safe, not fail open

`resolveAuthSocialProviders` gains an optional `remoteAvailability` argument.
Precedence, narrowest wins:

1. platform capability (compiled module + configured client ids) — hard ceiling
2. remote availability — can only turn things **off** within that ceiling
3. the iOS 4.8 rail — applied last, unconditionally

If the fetch fails, times out, or returns garbage: **fall back to the compiled
defaults**, which are the values shipping today. Never "all on" (that is the
violation) and never "all off" (that locks everyone out of login). Cache the last
good response so a flaky network does not flap the sign-in screen.

### Files

- `apps/api/src/auth-provider-availability/` — schema, service, public controller,
  admin controller, iOS-rule validator + spec
- `apps/app/src/api/backendIntegrationScope.ts` — accept `remoteAvailability`,
  keep the rail
- `apps/app/src/auth/useAuthProviderAvailability.ts` — fetch, cache, fallback
- `apps/app/src/screens/CustomerAuthScreen.tsx` — pass it through
- `apps/admin/src/components/auth-provider-config/` — the matrix UI
- `knowledge/identity/auth-providers.md` — document that truth moved

## Slices

Each slice is independently shippable and leaves the app working.

1. **Backend contract + the rail.** Schema, public GET, admin GET/PATCH,
   capability gate, audit row, and the iOS validator. Tests: the rail rejects
   "Google on / Apple off" for iOS, allows it for Android, allows Apple-only.
   Nothing reads it yet — zero client risk.
2. **Client consumption, fail-safe.** Wire `remoteAvailability` in, with fallback
   to compiled defaults. Tests: fetch failure keeps today's behaviour; remote can
   disable a supported provider; remote **cannot** enable an unsupported one; an
   illegal iOS combination arriving from the API is ignored client-side.
3. **Admin UI.** The matrix, unsupported cells rendered as unavailable with the
   reason, and the 409 surfaced as a readable message rather than a toast saying
   "error".
4. **Docs + rollout.** Seed the collection with exactly today's values so
   enabling this changes nothing on day one, then hand the team the screen.

## Verification

- API: `npm run test:cov -w gogocash-api` — the rail's spec is the load-bearing test
- App: `npm test` and `npm run test:render` in `apps/app`
- Admin: `npm run test:coverage -w gogocash-admin`
- Manual: flip Google off for Web in admin, reload the site, confirm the tile
  disappears; attempt "Google on / Apple off" for iOS and confirm the save is
  refused with the rule named
- Seed check: with the collection empty, every platform must behave exactly as it
  does today

## Do not

- Do not let the admin panel be the only thing standing between the app and a 4.8
  violation. The rail belongs in code, on both sides.
- Do not expose Apple for Android or LINE/Telegram for native. They cannot work.
- Do not fall back to "all enabled" on a fetch error.
- Do not ship slice 3 before slice 2's fallback tests are green — an admin UI that
  writes to something no client safely reads is a trap.
