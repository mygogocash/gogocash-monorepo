## What

The approved member page redesign (Page 3, `/withdraw/[id]`, approved 2026-10-14) has a "Login and tracking history" section. It shows a User log table with date and time, action and IP. The admin reads this from `user.userLog: { action, at, ip }[]`.

The backend never records or returns this data:

- `userLog` appears only in `apps/admin`, in the type, the page and the mock. `apps/api`, `admin-api`, `customer-api` and `packages` have no sign-in log, login history, last-login or IP field.
- The withdraw detail payload (`WithdrawUserSummary`) has no `userLog`. The admin parity test lists `userLog` in `MOCK_ONLY_FIELDS`, which means "the API does not return this today".
- The auth controller says so itself: narrowing the sign-in alert "needs a stored device/IP fingerprint, which this codebase does not keep".
- Today a sign-in produces only two things. The `security.new_sign_in` email is sent at most once per user, method and UTC day. The PostHog `user_login` event is consent-gated, has no IP, and admins cannot read it.

So in production the tab always shows "Login tracking data will appear here." Locally the mock has three sample rows, so reviewers see a full table.

The design needs:

- One row per successful member sign-in or registration: time (stored in UTC, shown in Bangkok time), action (for example `Sign in · LINE`), IP, and if available the platform and app version.
- A date range filter, an IP search box and pagination.

## Why it matters

- Support and fraud review cannot answer "who signed in to this account, when, and from where". This comes up when a member says they did not make a withdrawal request.
- The tab looks broken for every member.
- IP addresses and login events are personal data under the PDPA. The Privacy Notice (v3.0, §4.3) already says we collect "IP address" and "Login events, session timestamps, and authentication activity". Row 9 ("Security logging, access audit, and incident response") sets 90 days of retention. We store none of this today. Once we start, retention, access (data export) and erasure must cover the new rows from the first day.

## Proposed change

1. **Store (API).** Add a new collection, for example `member_sign_in_events`, with one row per event. Fields: `user_id`, `at`, `action` (`sign_in` | `register`), `auth_method` (`firebase`, `line`, `telegram`, `telegram_miniapp`, `minipay`), `ip`, `ip_trusted`, `platform`, `app_version` and a truncated `user_agent`.
   - Add an index on `{ user_id: 1, at: -1 }` and a TTL index on `at` at 90 days, to match Privacy Notice row 9.
   - Register the schema in the data-contract build (`packages/db/contracts/code`). This keeps the drift sweep and the Postgres migration (#3009) in sync.
2. **Record on the auth path.** Write one row beside each existing `notifyNewSignIn` call: `log-in`, `register`, `minipay-siwe`, `log-in/telegram`, `log-in/telegram-miniapp` and `line-login`.
   - Registrations are recorded too, with `action: register`. Note that `notifyNewSignIn` returns early for registrations, so the write cannot live inside it.
   - Fire and forget: if the write fails, log a warning and still let the member sign in.
   - Optional: also record `sign-out-everywhere` as a security action.
3. **Trusted IP only.** Move the client-IP rule from `RateLimitGuard.resolveClientKey` into one shared helper and use it in both places. It trusts `cf-connecting-ip` only when the Cloudflare edge secret matches.
   - When the IP cannot be trusted, store the best-effort value with `ip_trusted: false`. The admin shows it as "unverified".
4. **Kill switch.** Put the write behind an API flag (for example `MEMBER_SIGN_IN_LOG_ENABLED`), off by default. Document it in `knowledge/delivery/kill-switches.md`.
5. **Admin read endpoint.** Add `GET /admin/users/:userId/sign-ins?from=&to=&ip=&page=&limit=`.
   - Access: viewer role, plus the same market access check as `list-check-admin`.
   - Filters: dates are Bangkok calendar days; `ip` matches exactly or by prefix (for example `203.0.113.`).
   - Results come newest first. Page size is at most 100.
   - Response shape: `{ rows: [{ at, action, authMethod, ip, ipTrusted, platform, appVersion }], total, page, limit }`.
   - Audit every read with `recordAdminRead` (for example `user.sign_ins_viewed`). Add the route to the API route inventory.
   - Do not add these rows to `listCheckWithdrawNew`. That payload also serves the customer route.
6. **Admin page.** The Login tracking tab calls the new endpoint when it is opened, the same way `UserReferralsTab` does. It shows the date filter, the IP search and pagination.
   - Remove `userLog` from the admin `User` type, the mock user and `MOCK_ONLY_FIELDS`.
   - Serve the mock rows from a matching mock route.
7. **PDPA.**
   - Erasure: delete the member's rows in `purgeDueAccountDeletions` before the anonymizing `$set`, like the other purges, and retry on the next run if it fails. Any admin "Delete user data" API built later must call the same purge. Today that button posts to a route that only the admin mock serves.
   - Access: add the member's rows to the PDPA export bundle (`PdpaDataBundle`).
   - Retention: 90 days by TTL (row 9). If the owner wants a longer fraud-basis period (row 4), the notice and the TTL change together.

## Acceptance criteria

- [ ] With the flag on, each auth route writes exactly one row when a sign-in or registration succeeds. Each row has time, action, method and IP. A failed sign-in writes no row. A failed log write does not fail the sign-in. Unit tests cover every route.
- [ ] When the edge secret matches, `ip` is the `cf-connecting-ip` value and `ip_trusted` is true. When the secret is missing or wrong, `ip_trusted` is false. Tests cover both cases.
- [ ] With the flag off, no rows are written. The flag is listed in the kill-switch runbook, and `kill-switch-inventory.spec.ts` passes.
- [ ] `GET /admin/users/:userId/sign-ins` returns rows newest first, filters by date range (Bangkok days) and IP, and paginates. It rejects a page size over 100. It enforces the viewer role and market access, and it writes an admin read audit row.
- [ ] The TTL index removes rows older than 90 days.
- [ ] Account erasure deletes the member's sign-in rows, and the PDPA export includes them. Tests cover both.
- [ ] `data-contract-drift.sweep.spec.ts` and `api-route-inventory.spec.ts` pass with the new collection and route.
- [ ] The admin Login tracking tab shows real rows with the date filter, the IP search and pagination. `userLog` is gone from the admin type, the mock and the parity allowlist.
- [ ] Owner step: the owner confirms the retention period and turns the flag on in production. If `CF_EDGE_SECRET` is not set in production, every IP is stored as unverified until it is.

## Where to look

- `apps/admin/src/types/withdraw.ts:91-95` (`UserLogEntry`), `:132` (`userLog?`)
- `apps/admin/src/components/withdraw/WithdrawDetail.tsx:121` (tab), `:2096-2145` (table and empty state)
- `apps/admin/src/app/api/mock/data.ts:1319-1327` (sample rows), `apps/admin/src/lib/mockApiCore.ts:1247`
- `apps/admin/src/app/api/mock/withdrawUser.contract-parity.test.ts:52-64` (`userLog` in `MOCK_ONLY_FIELDS`)
- `apps/admin/src/components/referral/UserReferralsTab.tsx` (tab that fetches on open)
- `apps/api/src/withdraw/admin-user-summary.ts:26-30` (payload also serves the customer route), `:41-92` (`WithdrawUserSummary`, no `userLog`)
- `apps/api/src/withdraw/withdraw.controller.ts:228-248` (admin detail route: access check and read audit)
- `apps/api/src/auth/auth.controller.ts:199-245` (`notifyNewSignIn`; `:210` "does not keep" a device/IP fingerprint); call sites `:285`, `:376`, `:459`, `:473`, `:503`, `:789`; `sign-out-everywhere` at `:877`
- `apps/api/src/auth/rate-limit.guard.ts:240-290` (trusted client-IP rule)
- `apps/api/src/admin/activity/admin-activity-read.ts:197` (`recordAdminRead`)
- `apps/api/src/user/user.service.ts:2262` (`purgeDueAccountDeletions`), `:2500` and `:2560` (purge before anonymize)
- `apps/api/src/pdpa/pdpa-gather.service.ts:110` (`PdpaDataBundle`)
- `apps/api/src/audit/data-contract-drift.sweep.spec.ts`, `apps/api/src/audit/api-route-inventory.spec.ts`, `apps/api/src/audit/kill-switch-inventory.spec.ts`
- `apps/app/src/legal/privacyNoticeMarkdown.ts:2` (§4.3 data collected automatically; retention row 9 is 90 days)
- `apps/admin/src/lib/api/withdrawUserContactApi.ts:44` (admin "Delete user data" posts to `/withdraw/delete-user-data`; no API route on main)

## Pre-existing

This is not a regression. The `userLog` type, the Login Tracking tab and the mock rows have been on main since at least #373 (2026-07-19). The API has never served the data. #1981 (2026-08-18) added the parity guard and marked `userLog` as mock-only.

## Related

- #3435: account erasure gap for Google sign-ins. The new sign-in rows must join the same erasure path.
- #3009: Mongo to PlanetScale migration. The new collection must be in the data contracts.
- #2292: the earlier PDPA retention decision for consent records. It is the precedent for how retention is decided.