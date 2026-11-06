---
name: gogocash-admin-api-endpoint
description: >
  Add or change a GoGoCash admin API route without the findings reviewers keep
  raising: a wrong role or country gate, a global setting a region lead or
  country admin can change, unpinned RBAC and route-inventory counts, an
  error code the client never sees, an unlogged personal-data read, no rate
  limit, a mock that disagrees with the server, or a shared read that scans.
  Use when adding or changing a route in apps/api/src/admin/** or any
  admin-facing controller (AuthAdminGuard, @Roles), an admin-v2 contract, or
  the route-inventory and RBAC specs, and when resolving a route-count
  conflict with main.
---

# Admin API endpoint: what reviewers check

Drawn from the fresh reviews of #5196, #5197, #5199, #5213, #5229, #5282 and
#5296 (Nov 2026). A route that writes money also needs `gogocash-money-write`.
Running tests: `gogocash-api-testing`; real-Mongo specs:
`gogocash-money-write` section 10. The page side: `gogocash-admin`.

## 0. Before code

- Write the role and scope matrix first: per route, the minimum rank, any
  permission, and per country or global. A country-scoped Super Admin is a row.
- Treat the siblings in the same PR (the list, its summary, its export, its MCP
  twin). The sibling you skip is next round's finding.

## 1. Guards and the Super Admin rank

```ts
@UseGuards(AuthAdminGuard, RolesGuard) // class level, or on the method
@Roles('support')                      // on every route, reads included
@RequirePermission('legal:manage')     // optional catalog permission
```

- Rank (`roleHasAccess`, `admin/user-admin/schemas/user-admin.schema.ts`):
  `viewer` < `support` < `approver` < `superadmin`. UI names map onto it
  (`super_admin`, `admin`, `editor`, `viewer`). `accountant` ranks as viewer.
  A missing role counts as viewer; an unknown or custom role id ranks -1, so
  it fails even `@Roles('viewer')`.
- `RolesGuard` with no `@Roles` fails open. Declare a tier on every route,
  `viewer` for reads.
- A custom role passes only through `@RequirePermission(...)`, and only on a
  route whose `@Roles` floor is `approver` or lower (#4262): a
  `@Roles('superadmin')` route admits none, except a `@MoneyApproval()` route
  while `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1` (next point). A built-in rank
  never skips `@Roles` with a permission, except the built-in Accountant on a
  `@MoneyApproval()` route (next point).
- Money approval routes carry `@MoneyApproval()` (`admin/money-approval.ts`).
  `RolesGuard.decideMoneyApproval` checks `withdraw:approve` before any rank.
  With `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1`, every holder passes, a custom
  role included, even on a `@Roles('superadmin')` route; a non-holder is
  refused, a Super Admin included (`@MoneyApproval('handler')` instead lets a
  non-holder do the route's other work, and the handler calls
  `assertMoneyApprover` for the money part). With the switch off, the built-in
  Accountant holding it passes too, and everyone else keeps the rank rules.
  Count holders of `withdraw:approve` as money approvers in the role matrix.
- Rank is not scope: `@Roles('superadmin')` admits a country-scoped Super
  Admin. Sections 2 and 3 are separate checks.
- `@AdminMcpRead()` / `@AdminMcpWrite()` only when the ticket asks. MCP writes
  stay off in production.

## 2. Market and country scope

`const access = await this.adminScope.resolveFromRequest(req);` then the
helpers in `admin/scope/admin-geo-scope.ts`:
- Lists take two steps, and the second is never skipped:
  1. Clamp what was asked for: `clampRequestedMarket(query.market,
     access.countrySet)` (or `clampRequestedCountry`). `{ kind: 'empty' }`
     answers an empty page, and an assignment with no country
     (`isEmptyCountryAssignment`) reads nothing. `{ kind: 'value' }` is a
     market inside the set.
  2. Restrict the query to the admin's countries, whatever the clamp said.
     For a `market` field (members, conversions, withdrawals):
     `mergeMarketScope(query, access.countrySet)`, which also counts rows with
     no market as the home market's. For an offer's countries
     (`countries_iso`; a brand list goes through its offers):
     `countrySetInClause(access.countrySet)`, which returns null for
     head office and also for an assignment with no country, so check
     `isEmptyCountryAssignment` first. That clause owns an `$or`: put it and
     any search `$or` under `$and`, never one over the other. For a
     member's rows that carry no market field (`walletadjustments`,
     `points`, `scheduled_rewards`: wallet adjustments, point grants, later
     payouts), scope through the member. Never put `mergeMarketScope` on
     that collection: it counts a row with no market as the home market's
     (`TH`), so a Thai admin sees every country's rows and a Vietnamese
     admin none. Use the four stages of `rewardsSummaryPipeline`
     (`rewards-summary.ts`), all left out for head office
     (`marketScopeFilter(access.countrySet)` is null there): `$lookup` the
     member from `users` by `user_id` into `member`; `$unwind` it with
     `preserveNullAndEmptyArrays: true`; `$match` `member.market` against
     `marketScopeFilter(access.countrySet).market`; then `$unset: 'member'`,
     or project the row's own fields, as `RewardsService.listHistory` maps
     its rows. Without the `$unset`, every row carries the member's whole
     `users` document (email, phone and the rest). Without the `$unwind`, a
     row whose member is gone (an orphan) is hidden from every admin but
     head office. With it, the orphan counts as the home market's, like a
     member with no market: a Thai admin sees it, a Vietnamese admin does
     not. That `$lookup` filters, so it comes before the page cut: keep the
     `$match` before it indexed and bounded (section 10).
  `{ kind: 'unrestricted' }` only means no market was asked for. For a
  country admin it never means "no filter": a list that skips step 2 shows a
  Thai Super Admin every country's members. Model: the body of
  `getWithdrawAll` in `admin.service.ts` (clamp, build the query,
  `mergeMarketScope`, then the search). Copy the body only: its signature
  defaults `access = HQ_ACCESS`, and its controller falls back to
  `HQ_ACCESS` when there is no scope service. A new personal-data or money
  route takes `access` with no default and refuses without the service (403,
  as `exportConversionList` does), so a sibling that forgets `access` (an
  export, an MCP twin) cannot read every country.
- One record: `assertInScope(marketCodesOf(row), access.countrySet)` before
  anything else is read or written (an offer:
  `assertOfferReadable(tokensFromOffer(offer), access.countrySet)`). A row
  with no market is refused to a country admin. The 403 carries the message
  `ADMIN_GEO_OUT_OF_SCOPE` ("This record is outside your assigned markets.")
  and no code, so a client cannot branch on it.
- Personal data or money with no `AdminScopeService`: 403, as
  `exportConversionList` does. `HQ_ACCESS` is a fallback for specs, not for
  new routes.
- Specs: with no `?market`, a Thai admin does not find a Vietnamese member;
  an assignment with no country reads nothing; a market outside the set reads
  nothing. On a list of rows with no market field, a Thai admin does not see
  a Vietnamese member's row, and a Vietnamese admin does; an orphan row is
  seen by a Thai admin and not by a Vietnamese one; and no row carries the
  member document. Only a real `$lookup` proves these: a `*.mongo.spec.ts`
  run with `npm run test:mongo -w gogocash-api` (`gogocash-money-write`,
  section 10).

## 3. Settings that apply to every country

Who may change which setting is the founder's call: rule 25 in
`gogocash-founder-decisions/references/precedents.md` (R130, R138). Cite it;
do not restate or widen it in a PR. Read the helpers below before you
describe them: their code, not an issue's open or closed state, is what
holds.

- **The three global settings** (the referral offer card
  `PATCH /point/admin-referral-programme`, product access
  `PATCH /admin/product-access/:product`, the credit-score set-up
  `PUT /admin/credit-scores/config`): right after `requireAdminActor(req)`,
  `await requireGlobalSettingWrite(this.adminScope, req)`
  (`admin/scope/global-setting-write.ts`). It admits head office only
  (`access.scope.kind === 'hq'`): a region lead and a country scope both get
  403 `GLOBAL_SETTING_COUNTRY_SCOPED` (allowlisted, section 5) and nothing is
  stored. No scope service, or a scope read that throws, refuses too.
- **A new setting that applies to every country** uses
  `requireGlobalSettingWrite`, not `assertCanMutateGlobal`: it carries an
  allowlisted code and fails closed. A route that already holds `access`
  calls the check it shares, `assertGlobalSettingWrite(access)` (same file).
  That check is only as closed as the `access` it is given: resolve it with
  no fallback, and refuse with 403 when there is no `AdminScopeService`
  (section 2). Do not copy the Fee structure controller here:
  `AdminController.updateFeeRate` resolves `access` as
  `this.adminScope ? ... : HQ_ACCESS`, so if the service were ever unwired,
  a region lead's change to the referral bonus would pass as head office.
  `adminScope` is a required dependency today (only `adminRoles` is
  `@Optional()`), so that fallback never runs, but do not copy it. If the founder has not said who may change it, ask
  (`gogocash-founder-decisions`) before you pick a rule.
- **The Fee structure page and brand-wide settings** keep
  `assertCanMutateGlobal(access)` (the fee rate, categories, banners, catalog,
  legal documents and the other sites a grep finds), built on
  `canMutateGlobalBrand`. There a region lead counts as global, which rule 25
  keeps for Fee structure except its referral bonus (next point). Its 403
  has no code ("Country teams cannot change worldwide brand settings."), so
  a client cannot branch on it. Do not change it or `canMutateGlobalBrand`
  in a feature PR.
- **The Fee structure's referral bonus** (`referral_bonus_percent`, which
  the referral bonus reads through `resolveReferralBonusPercent`) is head
  office only (founder decision, 3 Nov 2026, #5366). `updateFeeRate` calls
  `assertReferralBonusWrite` (`admin/fee-rate-update.ts`) inside its
  transaction, against the stored record, before anything is written. It
  refuses anyone but head office with `assertGlobalSettingWrite`'s 403
  `GLOBAL_SETTING_COUNTRY_SCOPED` when the save changes the bonus or
  creates the fee record. A save that leaves the bonus out, or sends back
  the stored number, goes ahead on the other fields. A head-office-only
  field inside a wider save follows that model: the field's change is
  refused, not the route. Copy the field check, not the controller's
  `HQ_ACCESS` fallback (the new-setting point above).
- **The THB lists**: the membership tiers and the subscription plans store
  no market, and each is one THB list for every market, so they are
  Thailand's (founder, 6 Nov 2026, #5287). Their create, edit and delete
  call `assertCanMutateThbList(access, message)` (`admin-geo-scope.ts`)
  before the service: head office, a region that includes TH and a country
  team that includes TH write; any other admin gets 403 with the list's own
  words, and an assignment with no country the out-of-scope 403. This is the
  fee coupons' Thailand check without their country-team refusal, which
  still holds for the coupons. The page side reads
  `usePermissions().canMutateThbList`, never `canMutateGlobal`
  (`thbListWriteRule.parity.test.ts` pins the two together).
- Admin, for a global setting: read
  `usePermissions().canChangeGlobalSetting` (head office only,
  `lib/rbac/geoScope.ts`); the classic Fee structure page reads it for its
  referral bonus box. Do what the pages of the three settings do (#5408):
  - outside head office, grey the write control (it points at the note
    with `aria-describedby`) or leave it out, as the page does for a
    missing role;
  - say in one plain sentence that head office sets it for every country,
    so it is read only here;
  - where no role gate hides the control, keep it off until
    `usePermissions().ready`;
  - a write that is still refused shows the server's own words.
- Keep `usePermissions().canMutateGlobal` (head office or region) for the
  rest of Fee structure and the brand-wide pages. The page is never the
  only guard.
- Minting quests, rewards or points: `assertMintingIsHq(access)`.
- One HTTP spec per write, through the real filter, modelled on the
  `*.global-write.http.spec.ts` files: head office passes; a region lead and
  a country-scoped Super Admin each get 403 with the code and nothing is
  stored; reads are unchanged. The fail-closed cases live in
  `global-setting-write.spec.ts`.

## 4. RBAC and route-inventory pins

Pin every new or changed route in the same PR:
- `apps/api/src/admin/admin-rbac-guards.spec.ts` (guards, `@Roles`, permissions,
  rate limit); money controllers also in `admin-rbac-controllers.spec.ts`.
- `apps/api/src/audit/api-route-inventory.spec.ts`:
  - a classify test: `findRoute(inventory, 'GET', '/admin/...')` with
    `toMatchObject({ classification: 'role-gated', guards: [...], roles: [...] })`;
  - `expect(inventory.counts)`: +1 `total` per method and path, +1 `paths` per
    new path, +1 in its bucket (`role_gated`, `public`, `authenticated`,
    `partner_scoped`, `internal`), +1 `controllers` per new controller;
  - one dated comment line: route, tier, scope, MCP or not, read log.

**Count conflict after another route merged (the #5282 case).** Merge
`origin/main`, take main's numbers, add only your own deltas (#5282: +1
`total`, +1 `paths`, +1 `role_gated`), keep both comment lines, then run the
spec. Never take either side whole, and never copy numbers from a skill.

## 5. Error codes the client can act on

- A code the admin or app branches on must be listed in `FEATURE_ERROR_CODES`
  (`apps/api/src/common/feature-error-codes.ts`). `SanitisedExceptionFilter`
  strips any code that is not allowlisted. Add it in the same commit to
  `PINNED_FEATURE_ERROR_CODES` in `common/sanitised-exception.filter.spec.ts`;
  that spec also fails a listed code that no API source throws as
  `code: 'THE_CODE'` (or through a constant).
- `throw new ForbiddenException({ code, message })`, with a plain message that
  says what did not happen ("Nothing was credited.").
- Two refusals with the same status on one route need different codes (a
  merged-account 409 next to a key-clash 409, #5199 round 3 L3).
- 403 is final (the page offers no Try again). The API's own 503s write
  nothing, and mean "try again later" only when the server says so
  (`Retry-After`, an in-flight repeat). A kill-switch 503
  (`REWARD_BATCH_DISABLED`, `REWARD_SCHEDULE_DISABLED`, an index not ready)
  refuses until someone flips the switch, so a page offers no Try again on it.
- DTOs: `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, ... })`
  and a type decorator on every field, so an array sent for a string is 400,
  not 500. Pin it (#5213 L4).

## 6. Activity, audit and personal-data reads

- Every write records one Platform activity event (`AdminActivityService`).
  Money and security writes use `appendRequired(input, session)` inside the
  transaction, so a lost audit row aborts the write.
- A read that shows member data (detail, list rows, an export, a search by an
  exact User ID, #5303) writes one `appendRead(...)` row before the response is
  sent. Register the action in `ADMIN_READ_ACTIONS`
  (`admin/activity/admin-activity-read.ts`). Metadata comes only from its
  allowlist (`result_count`, `page`, `limit`, `query_kind`, `query_len`,
  `subject_ids`, `market`; `classifyAdminSearch(search)` for a search), kept
  365 days. A list that shows no member data (counts, settings) writes none.
- Server logs (`Logger`) carry a reason and a currency code, never a member
  id, email or phone. Activity rows are the audit trail, not logs: they name
  the member (`subject_ids` on a read row, `user_id` on a grant).

## 7. Rate limits and exports

- `@UseGuards(RateLimitGuard)` with `@RateLimit({ windowMs: 60_000, max: 10 })`
  (`auth/rate-limit.guard.ts`, `auth/rate-limit.decorator.ts`) on exports, bulk
  reads and any read that loads a whole ledger into memory (#5229 L4). The
  default bucket is per client IP and per route; `key` only merges routes into
  one bucket, still per IP. Admins behind one office NAT share it: for a
  per-admin budget add `authenticatedPrincipal: { maxPerClient }`.
- Exports: `support` floor, a row cap that refuses instead of truncating,
  money cut not rounded, and a file date that matches the admin's Bangkok-day
  file names (#5213 L5).

## 8. Contract first, mock and parity in the same PR

1. Types, paths, codes and pure helpers in `packages/contracts/src/admin-v2-*.ts`.
2. The admin mock (`apps/admin/src/lib/mockAdminV2*.ts`, served by
   `apps/admin/src/app/api/mock/[...path]`) answers the same shape and the same
   refusals: a 400 from the API is a 400 from the mock (#5229 L5, #5213 L3).
3. The parity test `apps/admin/src/app/api/mock/<area>.contract-parity.test.ts`.
4. Contract comments describe what the server does now, not what it used to.

## 9. Kill switches

A new `*_ENABLED` switch gets a row in `knowledge/delivery/kill-switches.md`
(what off does, the default); `apps/api/src/audit/kill-switch-inventory.spec.ts`
fails one missing there. A flag that is not a kill switch goes into its
`NOT_A_KILL_SWITCH` list with a reason. State the default in the PR body.

## 10. Live regression first on shared read paths

First ask: does this run on every request, for users the feature never
touches? #5196 ran an unindexed `$or`/`$expr` scan of `users` on every
account-deletion cancel; #5296 ran a `$lookup` per order in `$facet`, with no
`maxTimeMS`, on the dashboard read pages 7 and 10 share.

- Bound every query: an indexed filter, `.limit()`, and `.maxTimeMS(...)`
  (see `REWARDS_READ_MAX_TIME_MS`). A timeout fails; it never answers empty or 0.
- No unindexed scan, `$expr` or `$where` on a large collection on a request
  path. Name the index in the PR and attach `explain('executionStats')` for a
  realistic range (`all` and `30d`) from a local or preview copy.
- `$lookup` after the page cut, not per row before it.
- Stable paging: sort on a unique tail, `{ createdAt: -1, _id: -1 }`.
- Indexes are migration-owned (`autoIndex: false`, a `migrate:*` script).
- For the untouched: the same status, message and query count as main, shown.

## Before review

- `cd apps/api && npm run typecheck && npm run lint:ci`, and
  `npm exec -- knip --no-progress` at the root.
- The touched unit specs, plus the RBAC and inventory specs:
  `npm test -- <paths>` in apps/api, also under `TZ=UTC`. jest drops a path
  that matches nothing without a word, so give full spec file paths and
  check that the total on jest's `Test Suites:` line equals the number of
  paths you gave.
- The touched real-Mongo and e2e specs (`*.mongo.spec.ts`,
  `*.mongo.integration.spec.ts`, `test/*.e2e-spec.ts`): `npm test` skips
  the first two families and exits 0, and never runs the third. From the
  repo root, run them with `npm run test:mongo -w gogocash-api -- <paths>`
  (`gogocash-money-write`, section 10), also under `TZ=UTC`, and paste its
  output into the PR body. The member-scope cases of section 2 are proven
  only there.
- Money, personal data or sign-in: open the PR as a Draft (`gogocash-ship-pr`).
