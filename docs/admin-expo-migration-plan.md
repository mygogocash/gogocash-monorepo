# Admin panel → Expo migration plan (end to end)

> **SUPERSEDED 2026-10-07.** Founder Kunanon asked to remove native admin.
> `apps/admin-native` is deleted. Next.js `apps/admin` is the only admin.
> Do not treat this plan as current work. The API native-session and
> native-write kill switches remain fail-closed until a separate security
> review retires them. The Next.js headless grid flag
> (`apps/admin/src/lib/grid/gridFlag.ts`) still says "Phase 1 of the Expo
> migration" — that premise is dead; the flag itself was left in place.

**Status (historical):** approved by the founder 2026-08-09 with the tradeoffs below stated
and accepted. This was the executable plan. Every count is measured, not
estimated; two earlier risk claims were wrong and are corrected in place.

## Decision and accepted tradeoffs

Moving `apps/admin` from Next.js to Expo. Recorded objections, accepted:

- Multi-month effort across 116,632 LOC.
- Charts and the withdraw grids are replaced, not ported.
- Delivers an iOS/Android admin surface with no requested use case.
- The Next.js BFF and edge middleware disappear.

## Corrections to the first assessment

| Claim                      | Reality                                                                                                                                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Replaces every data grid" | **MUI X Data Grid is used in 2 files**, both `components/withdraw/`. One screen.                                                                                                                                                                            |
| "Auth must be rebuilt"     | **For WEB, the API side is already complete.** `POST /admin/login` issues the httpOnly refresh cookie today; `/admin/session/refresh` and `/admin/session/logout` exist. Phase 0 is client-side only. **This does NOT extend to native — see Amendment 2.** |

## Measured scope (2026-08-09)

| Metric                                   | Count                       |
| ---------------------------------------- | --------------------------- |
| Files (`.ts` / `.tsx`)                   | 707                         |
| Lines                                    | 116,632                     |
| App Router pages                         | 76                          |
| Server route handlers                    | 3                           |
| Files importing `next/*`                 | 149                         |
| `"use client"` directives                | 179                         |
| `next-auth` files                        | 21                          |
| `document.` / `window.` / `localStorage` | 46 / 36 / 14                |
| MUI X Data Grid                          | **2**                       |
| ApexCharts / Recharts                    | 9 (5 real, 4 template/test) |
| FullCalendar                             | 1 (template demo)           |

### Route inventory — 76 pages, but not 76 to migrate

| Group                                                                                                                                                          | Count  | Action                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------ |
| TailAdmin template demos — `(ui-elements)/*`, `(chart)/bar-chart`, `(chart)/line-chart`, `(tables)/basic-tables`, `(forms)/form-elements`, `blank`, `calendar` | **13** | **Delete, do not migrate.** Dead template scaffolding. |
| Auth — `signin`, `signup`, `forgot-password`, `reset-password`, `accept-invite`                                                                                | 5      | Rebuild in Phase 0/2                                   |
| Error — `error-404`, `403`                                                                                                                                     | 2      | Trivial                                                |
| Product screens                                                                                                                                                | **56** | Migrate, ordered by risk                               |

Deleting the 13 template routes is worth doing immediately and independently of
this migration.

### Product screens by risk band

**Money path — migrate last, never without parallel run**
`withdraw`, `withdraw/[id]`, `coupon/withdraw-fee`, `transactions`,
`commission-management`, `conversion`, `conversion/add`, `points`, `reward`,
`fee`, `membership`, `subscription`, `missing-orders`, `stuck-reservations`

**Catalog / content — migrate mid**
`brands` (+`[id]`, `create-brand`, `pending/[id]`), `catalog/*` (6),
`category`, `coupon` (+`[couponId]/insight`, `history`), `banner` (+3),
`quest` (+2), `deeplink`, `discover`, `search-config`, `legal`, `policy`

**Read-mostly — migrate first**
`dashboard`, `executive`, `activity`, `users`, `users/mycashback`,
`admin-users`, `roles`, `profile`, `partners` (+`[key]`), `referral`,
`credit-score`, `gogopass`, `support`

## Auth: what exists, what Phase 0 changes

### Already shipped in `apps/api/src/admin/session/`

- `ADMIN_REFRESH_COOKIE` = `admin_refresh_token` — `httpOnly`, `secure`,
  `sameSite: 'strict'`, path-scoped to `/admin/session`
- `AdminSessionService` — `ADMIN_ACCESS_TTL` 15 min, `refresh()`
- `POST /admin/session/refresh`, `POST /admin/session/logout` (both rate-limited)
- `POST /admin/session/bff/logout` — authenticated account-generation revoke for
  the current stateless NextAuth/BFF bearer
- `admin-session-origin.ts` — origin validation (CSRF defence)
- `POST /admin/login` already calls `adminSessions.issueTokens` and sets the
  cookie via `@Res({ passthrough: true })`

### What admin does today instead

NextAuth Credentials provider (`app/api/auth/[...nextauth]/route.ts`) →
JWT session cookie → BFF (`/api/backend/[...path]`) attaches
`Authorization: Bearer` server-side. Visible sign-out now revokes that bearer by
advancing `session_version` before NextAuth deletes its cookie. 21 files touch
`next-auth`.

### Target

Browser holds the access token **in memory only**. The refresh cookie is
httpOnly and unreadable by JS. On 401, call `/admin/session/refresh`, retry
once, else redirect to signin. Same "admin JWT never persisted in JS" property
the BFF provides, with no web server needed.

## Component replacement matrix

| Current                            | Files                                                   | Replacement                                                                 | Risk                                                              |
| ---------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| MUI X Data Grid                    | 2 (`WithdrawDetail.tsx`, `WithdrawDetailLazyGrids.tsx`) | Headless core + adapter, built — see Amendment 1                            | **High, not medium** — a correctness problem, not a rendering one |
| ApexCharts / Recharts              | 5 real                                                  | `victory-native` + `react-native-svg`                                       | Low                                                               |
| FullCalendar                       | 1 (template)                                            | Delete with the template routes                                             | None                                                              |
| MUI Material                       | 11                                                      | RN component set or bespoke                                                 | Medium                                                            |
| Tailwind classes                   | pervasive                                               | RN `StyleSheet` + `src/theme/` tokens — **NOT NativeWind**, see Amendment 3 | **High** — pervasive, mechanical, high volume                     |
| `document`/`window`/`localStorage` | 96                                                      | RN equivalents / `expo-secure-store`                                        | High volume                                                       |

## Amendments (2026-08-09, after building Phase 0 and Phase 1)

Both corrections run the same direction: the original estimates counted files
and imports, while the real cost lives in semantics.

### Amendment 1 — the Data Grid is a correctness problem

Rated "medium risk, 2 files, one screen". That counted imports, not columns.

`WithdrawDetail` defines six or more `renderCell` implementations and at least
two `valueGetter` columns computing money from the whole row:

```text
field: "payout_ggc",  valueGetter: (_v, row) => conversionGgcEarning(row)
field: "payout_user", valueGetter: (_v, row) => conversionUserEarning(row)
```

Neither field exists on the record, and MUI passes `params.value` to
`renderCell` as the **valueGetter output**. Two failure modes follow, both
silent:

1. Sorting or filtering such a column against `row[key]` reads `undefined`, so
   every row compares as "missing" and the sort does nothing.
2. An adapter handing `row[field]` to `renderCell` renders `0.00 THB` on every
   row while looking entirely correct.

Both are wrong _numbers on a payout screen_, not layout bugs. Resolved by
`ValueAccessors` in `lib/grid/gridCore` and `fromMuiColumns()` in
`lib/grid/muiColumnAdapter`, whose tests assert equivalence against the real
`lib/conversionFormat` implementations rather than restating the formulas — so
they fail if either side drifts. The `"Extra cashback"` fee exemption is pinned
explicitly; it would have been lost by reimplementing the formula in a test.

### Amendment 2 — Phase 0's auth model does not port to native

Phase 2 says "port the auth flow from Phase 0". It cannot be a port.

Phase 0's security property is _the refresh token is httpOnly, so JavaScript
cannot read it_. React Native has no browser cookie jar and no httpOnly
semantics — JS owns the network stack. The guarantee does not weaken there; it
**ceases to exist**.

`apps/app` already demonstrates the native pattern: the session `access_token`
lives in `expo-secure-store` (hardware-backed) and travels as a Bearer header.
The only `credentials: "include"` in that app is `auth/telegramLogin.ts`, a
web-only widget flow.

Consequences:

- Native admin needs a **second** refresh-token strategy — secure-store, not a
  cookie — alongside the web one. Two trust models, not one.
- The API must return a refresh token **in the body** for native callers while
  continuing to set the cookie for web. That is a security-relevant API change
  requiring its own review, and it contradicts "the API needs no change".
- `admin-session-origin.ts` origin-gates refresh. A native client sends no
  browser `Origin`, so that guard needs a deliberate decision rather than a
  default.

**Phase 2 cannot begin until this is designed and reviewed.** It is a gate of
the same weight as the Data Grid prototype, and it was not in the original plan.

### Amendment 5 — `/withdraw/[id]` is not a read screen, and "9 money-path reads" was wrong

The plan counted nine money-path routes as read-only and therefore portable
ahead of the parallel-run window. Eight of them are. `/withdraw/[id]` is not.

The web detail is 1928 lines whose core is `handleCashbackAction`
(approve/reject, crediting a wallet), `updateWithdrawUserProfile`, and manual
mark-paid. Its data does not even come from a GET — it reads through
`POST /withdraw/list-check-admin/:id` and
`POST /withdraw/check-my-cashback-admin/:id`.

A read-only port would render something that looks like the web screen and
refuses the action operators open it for. That is worse than not porting it:
an absent screen sends someone to the web admin, whereas a crippled one wastes
the parallel-run window discovering the gap.

Reclassified `blocked`, requiring **both** the mobile-mutation decision and a
parallel run. The other eight shipped dark and are covered by tests.

Consequence for Phase 5: the money-path band can never fully port on the
current decisions alone. Five of thirteen money-path routes — four creation
forms plus this detail — are mutation surfaces.

### Amendment 6 — the backlog is now entirely decisions

With the eight read screens shipped, **zero** registry entries are `pending`.
All 13 unported routes are `blocked` with a stated reason. A test asserts this
(`screen-registry.test.ts`, "has NO pending work left").

This matters because "13 screens left" and "13 decisions left" are different
statements and only one of them is fixable by writing code. Porting cannot
resume until the mobile-mutation decision lands.

## Phases

Each phase stands alone. The project can stop at any boundary without stranding
work.

### Phase 0 — Auth cutover, on Next.js

Replace NextAuth with the existing `admin/session` cookie flow. **No framework
change. No UI change.**

- Client-side only; the API needs nothing.
- Removes 21 `next-auth` files and a bespoke auth layer.
- Fully reversible.
- Proves the session model in production before any Expo work.

**Exit criteria**

- Sign in / refresh / sign out work against `/admin/session`
- No admin token in `localStorage`, `sessionStorage`, or any JS-readable store
- 401 → single refresh attempt → retry → signin redirect, verified
- BFF no longer load-bearing for auth (may remain as a proxy)
- RBAC still enforced API-side (`AuthAdminGuard` + `RolesGuard` already do this);
  client guards are cosmetic only

**Rollback:** revert the commit. No data or API change.

**Stop condition:** if a JS-reachable admin token cannot be avoided, stop the
entire migration here.

### Phase 0.5 — Delete template routes

Remove the 13 TailAdmin demo routes and their components. Independent value,
shrinks every later phase.

### Phase 1 — Replacement decisions, prototyped

No Expo app code until each row of the matrix has a written decision and the
Data Grid replacement is prototyped **against the real withdraw detail screen
with production-shape data**.

**Exit criteria:** working prototype of the withdraw grid at parity for sorting,
filtering, pagination, and virtualisation. Signed off before Phase 2.

### Phase 2 — Expo shell + auth + read-only screens

**Blocked on Amendment 2.** Design and review the native refresh-token model
before any Expo code: secure-store storage, a body-returned refresh token for
native callers, and an explicit decision on origin-gating for clients that send
no `Origin`.

Then stand up the Expo app alongside the Next app and port the 13 read-mostly
screens. Both apps live simultaneously.

**Exit criteria:** an admin can sign in to the Expo app and use every
read-mostly screen; the Next app is untouched and still serving everything else.

### Phase 3 — Catalog / content screens

Migrate the mid-risk group behind a reverse proxy that routes per path. Both
apps remain addressable throughout.

### Phase 4 — Money path, last

`withdraw`, `transactions`, `commission-management` and siblings. Requires:

- Phase 1 grid prototype proven at parity
- Parallel run: both implementations available, admin can fall back per screen
- No cutover during a payout window

### Phase 5 — Decommission Next.js

Only after every route is migrated and the money path has run clean for an
agreed period. Delete the BFF, middleware, and `next-auth` remnants.

## Risks

1. **Tailwind → NativeWind across the whole UI** is now the largest cost. Not
   hard per file; large in volume.
2. **96 files use `document`/`window`/`localStorage`** and will not run on RN
   primitives.
3. **Withdraw grids** are money-path and the one genuine parity question.
4. **No parallel-run safety net** unless Phases 2-4 keep both apps addressable.
   This is a hard requirement, not a preference.
5. **Long-lived migration branch drift.** Ship each phase to `main` behind
   routing, never a months-long branch.

## Kill criteria

Stop and reassess if any hold:

- Phase 0 cannot deliver a session without a JS-reachable admin token.
- The withdraw grid prototype cannot reach parity.
- Both apps cannot be served simultaneously in Phases 2-4.
- Money-path screens cannot be parallel-run before cutover.

## Cheaper alternatives, recorded

Rejected in favour of Option A; retained so the reasoning survives:

- **Shared types only** — extend `packages/contracts`. Days.
- **PWA shell** over the existing responsive admin — about a day.
- **Stay on Next.js** — currently 16.2.12 / React 19.2.8, both current.

**Phases 0 and 0.5 are worth executing regardless of whether the migration
continues.**

## Related

`knowledge/delivery/environments.md`, `docs/TECH_STACK.md`

### Amendment 3 — the native login gap, and the styling row was wrong

Two corrections found while building Phase 2 increment 1.

**`native/refresh` was unreachable.** It shipped 2026-08-09 without the half that
feeds it: `admin.controller.ts:344` destructures
`const { refreshToken } = issueTokens(...)` and discards the 15-minute access
token, while `user-admin-service.ts:63` signs the login **body** token for
`7d`/`30d`. So the refresh token left the server only as `Set-Cookie`, and the
only token a non-browser client could obtain was a week-long admin bearer.
Enabling `ADMIN_NATIVE_SESSION_ENABLED` bought nothing. Closed by
`POST /admin/session/native/login`, which returns both tokens in the body, emits
no cookie, and always uses a 7-day refresh window (`AdminNativeLoginDto` has no
`rememberMe`).

**The NativeWind row above was wrong** and is corrected in place. `apps/app` has
never used NativeWind or Tailwind — it uses RN `StyleSheet` plus a token layer in
`src/theme/` over `@gogocash/brand-shell`. Left uncorrected, every porter would
have reached for a dependency this monorepo has deliberately never installed.

**The `localStorage` trap.** `apps/app`'s `createAvailableSessionStore` returns
the web store whenever `window.localStorage` exists — and its `catch` falls back
to it too. React Native defines `window`. Reusing it would put the admin refresh
token in `localStorage` on a web export, tripping this plan's own stop condition.
`apps/admin-native/src/auth/adminSessionStore.ts` therefore **throws** on web
rather than degrading, and branches on `Platform.OS`, never `typeof window`.

Increment 1 deliberately excluded: EAS, `expo-updates`, Sentry/PostHog/Firebase,
i18n, fonts, dark mode, RBAC extraction, and any write path (`seedMiniPay` is
`@Roles('approver')`).

### Amendment 4 — the inventory was wrong, and the backlog is now decisions

Written 2026-08-09 after porting 27 routes. Two corrections and one pattern.

**The screen count was never 55.** Five registry entries turned out not to be
screens at all, each found by opening the file rather than trusting the route
name:

| Route                    | What it actually is                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/users-admin`           | TailAdmin demo — title "Next.js Basic Table", fixture rows. **Deleted** from apps/admin along with ComponentCard, BasicTableOne, SearchTable. |
| `/deeplink`              | `redirect("/brands?tab=deeplink")`                                                                                                            |
| `/policy`                | `redirect("/brands?tab=policy")`                                                                                                              |
| `/coupon/history`        | `redirect("/coupon")`                                                                                                                         |
| `/commission-management` | `redirect("/brands?tab=commission")`                                                                                                          |

55 → 50. The plan's original 56 came from subtraction rather than enumeration;
the registry is now the enumerated truth and a test pins its length.

**`blocked` is not a slower `pending`.** PortStatus gained a third value
because collapsing them lets effort estimates treat "someone needs a day" and
"this needs a decision nobody has made" as the same thing. Every blocked entry
must state what unblocks it — a test walks the set and fails any that does not.

**Money-path ships dark.** Nine collections have a read path that is written,
tested, and unreachable: no route exists, and `resolveScreenTarget()` refuses
every money-path route without an explicit parallel-run approval entry. A test
asserts the module's ENTIRE export surface, so a mutation cannot be added
quietly. This separates "the code is ready" from "an operator can reach it" —
two decisions that should never share a commit on this band.

**Charts needed no library.** The plan named `victory-native`; both blocked
screens plot one numeric series against category labels, which flexbox Views
render. See Amendment 3 for the NativeWind correction, which was the same
mistake in the other direction.

### What actually remains

Code work is nearly exhausted. What is left needs a decision:

| Blocker                                                                         | Unblocks                                                                | Who              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------- |
| Two preview flags (`NEXT_PUBLIC_ADMIN_DIRECT_API`, `NEXT_PUBLIC_ADMIN_GRID_V2`) | Phase 0 cookie round-trip, Phase 1 grid benchmark                       | founder          |
| Mobile-mutation decision — may an admin phone alter catalogue state?            | 8 catalog editors                                                       | founder, product |
| Same decision + a payout-free parallel-run window                               | 4 value-minting forms (`/points`, `/reward`, `/conversion/add`, `/fee`) | founder          |
| A parallel-run window alone                                                     | 9 money-path read screens                                               | founder          |
| Real endpoints replacing 284 lines of fixtures                                  | `/executive`                                                            | engineering      |

If the answer to the mutation question is "mobile admin is read-only", the
migration finishes at roughly 36 of 50 and the remaining 14 are marked blocked
with that as the recorded reason — which is what `blocked` exists to express.

### Amendment 5 — issue #1652 makes the release boundary fail-closed

Written 2026-08-09 after auditing the historical follow-ups. This amendment
supersedes the operational conclusions above without rewriting their historical
snapshots.

- The enumerated native registry now contains **55** product routes: **51** are
  parity-ready and four remain blocked (`/quest/create`,
  `/quest/[questId]/edit`, `/points`, `/withdraw/[id]`). Every money-path route
  also lacks a committed parallel-run approval. Consequently
  `canDecommissionWebAdmin()` returns **false**.
- `NEXT_PUBLIC_ADMIN_DIRECT_API` is no longer a preview decision. Browser direct
  transport is hard-disabled in source and the resolver stays on the authenticated
  BFF even if a caller supplies the old flag or `directApi: true`.
- BFF sign-out is no longer cookie-only: it revokes the authenticated account
  generation through the BFF before deleting NextAuth state. Ambiguous server
  failures keep local state so the operator can retry.
- Native auth requires exact `ADMIN_NATIVE_SESSION_ENABLED=true` plus a fresh
  `ADMIN_NATIVE_SESSION_GENERATION`. Untyped old admin bearers are rejected;
  first rollout and rollback require the drain procedure in
  `knowledge/delivery/kill-switches.md`.
- Native writes require the global brake, handler capability, a committed source
  approval, and an environment capability allow-list. The committed approval
  list is empty, so no native mutation is currently authorizable.
- Reward and manual-conversion activation additionally require verified database
  migrations. These gates are source-enforced 503s, not checklist prose.
- There is still no EAS build, installed physical-device evidence, parallel-run
  acceptance, or deployed immutable revision containing this review. None of the
  earlier parity work is evidence that the web admin can be retired.

### Amendment 7 — the hosted web build cannot be signed into, so it is a smoke target only

Recorded 2026-08-10, after deploying the Phase 1 web lane to a Railway preview
service and discovering the wall at the login form.

`resolveAdminSessionStore()` in
`apps/admin-native/src/auth/adminSessionStore.ts` throws
`AdminSecureStoreUnavailableError("running on web")` whenever
`platformOS === "web"`. The source comment states the intent plainly: "There is
no web branch on purpose." The admin refresh token must never fall back to
`localStorage`, and the httpOnly-cookie session that the error message names
belongs to the **Next.js** admin — it is not implemented in admin-native.

The consequence is operational, not theoretical: the hosted admin-native web
build **cannot be signed into**. It builds, serves, boots, and renders the full
route directory, and sign-in still cannot complete because the session has
nowhere to live. No credential, password reset, or environment variable changes
that. This is Amendment 2 restated as a fact about a running deployment rather
than a risk about a future phase.

**Founder decision (2026-08-10):** the hosted web build is a
**build-verification target only**. Reviewing actual screens happens on a native
build, where `expo-secure-store` exists; the EAS `preview` profile is already
present. Implementing a web cookie session for admin-native was considered and
declined for now, because it is precisely the undesigned, security-relevant API
change Amendment 2 describes — the API returning a refresh token in the body for
native callers while still setting the cookie for web, plus a deliberate decision
about `admin-session-origin.ts`, which origin-gates refresh and which a native
client cannot satisfy because it sends no browser `Origin`.

What the web target does verify, and did:

- the Dockerfile web lane builds and the container serves
- `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`
- SPA fallback on a deep route, and `*.map` returning 404 ahead of that fallback
- that `EXPO_PUBLIC_*` values are inlined at export time, and which ones

What it can never verify: any authenticated screen, any data fetch, any
money-path fallback behaviour that depends on a session.

This is worth recording because every cheap signal on that deployment is green
while the app is unusable, and the failure is invisible until someone reaches the
login form. The origins defect fixed in PR #1670 was found exactly that way: the
environment table is read lazily, on the first call needing an API base URL, and
the auth guard redirects before that happens — so HTTP 200, correct headers, and
a fully rendered route directory all coexisted with a build that could not have
called the API even with a valid session.

Noted for honesty: the deployment that produced these findings was proposed in
contradiction of Amendment 2. The amendment had been read; its consequence for a
web deploy was missed.

Delivery notes for the surviving service
(`gogocash-admin-native-preview`, Railway `preview` environment):

- setting the config-as-code path alone leaves the builder on Railpack, which
  then fails with "No start command detected". The Dockerfile path has to be set
  explicitly on the service before the Dockerfile builder is selected.
- `railway redeploy` replays the previous deployment, so it re-runs a stale build
  even after the builder changes. A fresh deployment has to be triggered another
  way.
- `EXPO_PUBLIC_*` is inlined at export time, so any change to those values
  requires a rebuild, never a restart.
