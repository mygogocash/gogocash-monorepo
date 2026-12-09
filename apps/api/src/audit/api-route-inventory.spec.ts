import { readFileSync } from 'node:fs';
import path from 'node:path';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminForwarderGuard } from '../auth/admin-forwarder.guard';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { PartnerCredentialGuard } from '../partner/partner-credential.guard';
import { DEPLOYMENT_REVISION_HEADER } from '../offer/deployment-proof';
import {
  API_ROUTE_INVENTORY_SCHEMA,
  API_ROUTE_BUILD_INPUT_PATHS,
  MAX_PREVIEW_BODY_BYTES,
  PREVIEW_API_ORIGIN,
  PREVIEW_REQUEST_TIMEOUT_MS,
  assertCleanApiTree,
  classifyRouteSecurity,
  createApiRouteInventory,
  verifyPreviewRouteInventory,
  type ApiRouteInventory,
} from './api-route-inventory';

const REVISION = 'a'.repeat(40);

function findRoute(inventory: ApiRouteInventory, method: string, path: string) {
  const route = inventory.routes.find(
    (candidate) => candidate.method === method && candidate.path === path,
  );
  expect(route).toBeDefined();
  return route!;
}

function openApiDocumentFor(inventory: ApiRouteInventory) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of inventory.routes) {
    paths[route.path] ??= {};
    paths[route.path][route.method.toLowerCase()] = {
      operationId: `${route.controller}_${route.handler}`,
      responses: {},
    };
  }
  return {
    openapi: '3.0.0',
    info: { title: 'runtime', version: '1' },
    paths,
  };
}

function jsonResponse(value: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (!headers.has(DEPLOYMENT_REVISION_HEADER)) {
    headers.set(DEPLOYMENT_REVISION_HEADER, REVISION);
  }
  return new Response(JSON.stringify(value), {
    status: 200,
    ...init,
    headers,
  });
}

describe('API route inventory', () => {
  let inventory: ApiRouteInventory;

  beforeAll(async () => {
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      APP_ENV: process.env.APP_ENV,
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_INSECURE_LOGIN_PAGES: process.env.TELEGRAM_INSECURE_LOGIN_PAGES,
    };
    process.env.NODE_ENV = 'development';
    process.env.APP_ENV = 'dev';
    process.env.TELEGRAM_BOT_TOKEN = 'dummy-test-only';
    process.env.TELEGRAM_INSECURE_LOGIN_PAGES = 'true';
    try {
      inventory = await createApiRouteInventory(REVISION);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('builds a deterministic, value-free inventory from real Swagger and ModulesContainer metadata', async () => {
    const second = await createApiRouteInventory(REVISION);

    expect(inventory).toEqual(second);
    expect(inventory.schema).toBe(API_ROUTE_INVENTORY_SCHEMA);
    expect(inventory.source_revision).toBe(REVISION);
    expect(inventory.routes.length).toBeGreaterThan(300);
    expect(inventory.counts.total).toBe(inventory.routes.length);
    // +1 total / +1 path / +1 authenticated: POST /affiliate/tracking-link/status
    // (#1331) — the cache-only mint poll. Firebase-authenticated + terms-gated
    // like the mint it observes, so the `authenticated` count is the audit
    // confirming the new route is behind a guard, not public.
    // +1 controller, +2 paths, +2 role_gated: stuck-reservation-admin controller
    // with GET /admin/affiliate/stuck-reservations and
    // POST /admin/affiliate/stuck-reservations/clear.
    // -31 authenticated / +31 role_gated, total unchanged. Routes carrying
    // AuthAdminGuard with no @Roles were reachable by any authenticated admin,
    // because RolesGuard fails open on an empty requirement; declaring a tier
    // moves them from `authenticated` to `role_gated`. No route was added or
    // removed. The 31:
    //   3  withdraw reward minting (add-reward-conversion, create-reward-list,
    //      create-conversion-reward) -> superadmin
    //   7  TasksController, class-level -> superadmin. GETs that mutate: the
    //      monthly rank payout and conversion payment status.
    //   7  GoogleDriveController, class-level -> superadmin (0 callers)
    //   3  withdraw contact-change flow (send/verify OTP, update-withdraw-user)
    //      -> approver, tiered as one unit
    //   3  withdraw admin eligibility checks -> viewer (POSTs that only read)
    //   2  AdminController read POSTs -> viewer
    //   2  involve-xtra sync (campaigns, shops) -> superadmin
    //   2  InvolveController update/remove -> superadmin
    //   1  OfferController.updateCoupon -> approver, matching archiveCoupon
    //   1  AuthController.loginAi -> viewer (existence oracle only)
    //
    // Then a further -62 authenticated / +62 role_gated: every remaining admin
    // route carrying AuthAdminGuard without @Roles, all of them GET reads,
    // declared `viewer`. That grants exactly the access they already had --
    // `viewer` is the lowest tier and roleHasAccess is a rank comparison, so
    // every admin role satisfies it. The point is not to restrict them, it is
    // that a DECLARED tier cannot fail open, which is what lets the guard-tuple
    // audit become CI-blocking.
    //
    // `authenticated` is now 90, and none of those 90 is admin-guarded: they
    // are FirebaseAuthGuard customer routes. Zero admin routes remain ungated.
    // +1 controller, +2 total, +2 paths, +2 PUBLIC: AdminSessionController with
    // POST /admin/session/refresh and POST /admin/session/logout. `public` is
    // the correct and intended bucket, not an oversight the audit should have
    // caught: neither route carries an admin guard, because the httpOnly
    // refresh cookie IS the credential and the caller's access token has
    // usually just expired. Requiring a valid one would make refresh
    // unreachable exactly when it is needed. Both are rate limited, and
    // AdminSessionService re-reads the stored admin row and compares
    // session_version on every call. If either ever gains an admin guard, this
    // count moves and the change gets read.
    // +1 public path 2026-08-09: POST /admin/session/native/refresh. Public by
    // the same reasoning as the two routes above — the refresh token is the
    // credential — but it arrives in the BODY rather than a cookie, so no
    // origin gate is possible or needed. Disabled unless the native session
    // flag is exact true AND a valid generation is configured; otherwise 404.
    // +1 public path 2026-08-09: POST /admin/session/native/login. Paired with
    // native/refresh under the same session flag + generation gate — refresh
    // without login is unreachable surface, login without refresh strands a
    // native operator at 15 minutes. Public for the same reason /admin/login is:
    // the credentials ARE the authentication. Returns both tokens in the body
    // and takes no @Res(), so it cannot set a cookie.
    // +1 public path 2026-08-09: POST /admin/session/native/logout. It consumes
    // the body-held refresh credential, attempts server revocation before the
    // client clears secure storage, and remains callable after a generation
    // rotation so stale chains can still be killed.
    // +1 role-gated path 2026-08-09: POST /admin/add-conversion,
    // @Roles('superadmin'). Replaces a Next.js mock that reported success and
    // created nothing; matches the authority of the other conversion-MINTING
    // route rather than the 'approver' tier used for status edits. Frozen
    // 2026-10-21 (#3114 S1): still role-gated, so no count moves, but it now
    // answers 410 ADD_CONVERSION_FROZEN for every body and audits each attempt.
    // +1 role-gated path 2026-08-10: POST /admin/session/bff/logout. The active
    // NextAuth/BFF transport has no server refresh chain, so this viewer+
    // endpoint advances the authenticated account's session_version before the
    // browser deletes its stateless NextAuth cookie.
    // +1 controller, +5 paths 2026-08-10: GoGoPass RevenueCat entitlement
    // status/sync and attempt-scoped pilot permit reserve/release are Firebase-
    // authenticated and terms-gated; every mutation is also rate-limited.
    // POST /customer-billing/webhooks/revenuecat is intentionally in the
    // inventory's `public` bucket because it has no Nest guard; its service
    // verifies BOTH an exact Authorization value and the raw-body HMAC before
    // parsing or persisting the event.
    // +1 role-gated path 2026-08-10: POST
    // /admin/wallets/cashback-request/:conversionId, @Roles('superadmin').
    // Replaces a Next.js mock that reported success and wrote nothing. Matches
    // the tier of POST /admin/wallets/:userId/adjust rather than the 'approver'
    // tier used for conversion status edits, because approving transitions the
    // row to `approved` and checkWithdraw reads approved conversions as
    // balance — the transition IS a wallet credit. Its authority is bounded
    // BELOW the tier by an offer_name scope, so it can only resolve
    // operator-filed "Extra cashback" requests, never an arbitrary provider
    // conversion.
    // +1 role-gated path 2026-08-10: POST /point/admin-create-point,
    // @Roles('superadmin'). Replaces the second success-reporting Next.js mock;
    // matches the other value-MINTING routes rather than an edit tier. Its
    // Idempotency-Key header is optional because neither existing client sends
    // one — the ledger key falls back to the grant's own effect and a repeat is
    // refused as a duplicate rather than replayed as a success.
    // +1 authenticated path 2026-08-12: POST /pdpa/consent/account-link. The
    // bearer token is the only account authority; the install id comes from the
    // bounded PDPA header and the write is rate-limited and idempotent.
    // -1 authenticated path 2026-08-12: POST /offer/write-json deleted
    // (#1761) — it let any signed-in customer dump 1000 offers to a publicly
    // served file. Nothing called it; removing the route removes the surface.
    // +1 public path 2026-08-14: GET /auth/provider-availability. Public by
    // necessity, not by omission — the sign-in screen reads it BEFORE anyone can
    // sign in, so a guard would be a deadlock rather than a hardening. The
    // response says which login buttons to draw and carries nothing private; an
    // empty answer means "no opinion recorded" and every client falls back to
    // its compiled provider set.
    // +2 role-gated paths 2026-08-14: GET /admin/auth-provider-availability at
    // @Roles('viewer') — reading the matrix reveals no secret — and PATCH at
    // @Roles('superadmin'). The write decides which login buttons a released
    // binary shows, so it sits at the value-minting tier rather than an edit
    // tier: a wrong iOS value is an App Store Guideline 4.8 exposure on a LIVE
    // listing, where Apple can pull the app rather than reject an update. The
    // PATCH also declares auth.provider_availability, which names it a candidate
    // for the native admin app and opens nothing while approvals stay empty.
    // +2 role-gated paths 2026-08-16: GET /admin/market-availability at
    // @Roles('viewer') — the launch/brake matrix reveals no secret — and PATCH
    // at @Roles('superadmin'). The write is a money-path control twice over:
    // closing a market stops accounts being placed in it, and releasing a brake
    // opens withdrawal intake for that market, so it sits at the value-minting
    // tier rather than an edit tier. These two switches were environment
    // variables until now (LAUNCHED_MARKETS, WITHDRAWAL_REQUESTS_ENABLED_<M>),
    // which is why the API had no route for them. The service refuses to close
    // the home market with 409 regardless of role, since every unplaceable
    // account falls back there. The PATCH also declares market.availability,
    // which names it a candidate for the native admin app and opens nothing
    // while approvals stay empty.
    // +1 role_gated (#1874): POST /admin/release-quarantined-conversion.
    // Releases one `unmatched_attribution` quarantine after operator review,
    // gated at `approver` rather than `superadmin` — it moves an existing row
    // between states, like withdrawal approval, rather than minting value from
    // nothing. It appears here as role_gated, not authenticated, which is the
    // classification this count exists to hold still.
    // +1 role_gated: GET /admin/regions at @Roles('viewer'). Returns the
    // seeded HQ/region country graph so invite and scope pickers can assign
    // SEA without a deploy. Read-only; writing regions is not on this route.
    // +1 controller / +10 role_gated paths 2026-08-23: TrackingLivenessController
    // at /admin/tracking-liveness (list/detail/runs viewer; probe/relink/unhide
    // approver+brands:manage; catalog-sync and clear-override superadmin).
    // +2 controllers / +2 paths / +1 public / +2 role_gated 2026-08-23: App
    // chrome. GET /app-chrome is public by necessity — the bottom bar reads it
    // BEFORE anyone can sign in, so a guard would be a deadlock rather than a
    // hardening. The response says which 4th tab to draw and carries nothing
    // private; an empty collection means "compiled Quest default". GET
    // /admin/app-chrome at @Roles('viewer') and PATCH at @Roles('superadmin').
    // The write decides which destination a released binary leads with, so it
    // sits at the value-minting tier rather than an edit tier. The PATCH also
    // declares market.app_chrome, which names it a candidate for the native
    // admin app and opens nothing while approvals stay empty.
    // +2 controllers / +2 paths / +1 public / +2 role_gated 2026-08-23: Home
    // layout. GET /home-layout is public by necessity — the homepage reads it
    // BEFORE anyone can sign in. Empty collection means compiled Thailand
    // home order. GET /admin/home-layout at @Roles('viewer') and PUT at
    // @Roles('superadmin'). The PUT also declares market.home_layout, which
    // names it a candidate for the native admin app and opens nothing while
    // approvals stay empty.
    // +1 controller / +1 path / +2 role_gated 2026-08-23: Countries registry.
    // GET /admin/countries viewer; POST /admin/countries superadmin. Create
    // country inserts identity only — launch/brake stay on market_availability.
    // Native market.country_create is declared and unapproved.
    // +1 controller / +1 path / +1 public 2026-08-23: GET /countries so
    // clients can address a registered market without folding TW/SG to TH.
    // +0 controllers / +1 path / +1 role_gated 2026-08-24: PATCH
    // /admin/offer/{id}/country-membership tags countries_iso without cloning.
    // +0 controllers / +1 path / +1 authenticated 2026-08-25: PATCH
    // /withdraw/payout-details. Member-owned correction of reserved bank
    // snapshots; Firebase + terms + rate-limit. Amounts stay frozen.
    // +0 controllers / +1 path / +1 authenticated 2026-08-27: POST
    // /auth/link/email-password. Member-owned attach of a verified email +
    // Firebase password uid onto the current session; Firebase + terms +
    // rate-limit. Does not mint a second cashback account.
    // +1 controller / +4 paths / +5 authenticated 2026-08-27: GoGoSpend
    // diary. GET /spend/summary, GET+POST /spend/txs, POST /spend/imports,
    // GET /spend/imports/{id}. Firebase + terms + rate-limit. Empty
    // SPEND_ALLOWLIST_USER_IDS now admits everyone; a non-empty list is the
    // dogfood brake. Chrome `feature.spend` remains the country gate.
    // +1 controller / +3 paths / +2 authenticated / +2 public 2026-08-27:
    // POST /compare/rank (#2122) is public OptionalFirebaseAuth + COMPARE_ENABLED
    // fail-closed. Spend bank-link GET /spend/bank-link + POST
    // /spend/bank-link/connect (Firebase + terms). Public POST
    // /spend/bank-link/callbacks is the Salt Edge success/notify URL; we
    // re-fetch the connection instead of trusting the body.
    // +2 controllers / +6 paths / +5 role_gated / +1 public 2026-08-28:
    // Admin product-access (Spend/Compare Off|Allowlist|Everyone + grants)
    // plus public GET /product-access/me (OptionalFirebaseAuth). Empty
    // allowlist admits nobody. COMPARE_ENABLED remains the API brake.
    // +0 controllers / +1 path / +1 authenticated 2026-08-28:
    // POST /withdraw/coupons/lookup. Member lookup of a team withdraw-fee
    // coupon; remaining uses, no quantity increment.
    // +2 controllers / +6 paths / +7 total / +3 public / +4 role_gated
    // 2026-08-29: customer inbox. HMAC webhooks
    // POST /webhooks/line-messaging, GET+POST /webhooks/facebook-messenger
    // (public; signature/hub verify in service). Admin list/detail viewer,
    // POST send + POST link support+.
    // +0 controllers / +1 path / +2 total / +2 role_gated 2026-08-29:
    // PATCH /admin/profile (same path as GET) + POST /admin/change-password.
    // Self-service; viewer+; token subject only.
    // +0 controllers / +2 paths / +2 total / +2 role_gated 2026-08-29:
    // POST /admin/mycashback-claim/request + POST /admin/mycashback-claim/verify.
    // Approver + withdraw:approve; OTP possession proof. Member claim stays closed.
    // +1 controller / +8 paths / +11 total / +4 authenticated / +7 role_gated
    // 2026-08-30: push notifications phases 1–5. Member locale + device
    // registration/unregister routes are Firebase-authenticated. Admin campaign
    // list/detail/preview/create/update/send/cancel are role-gated; preview and
    // fan-out share one audience query, and sends stay behind exact opt-in flags.
    // +0 controllers / +3 paths / +5 total / +5 authenticated 2026-08-31:
    // GoGoSpend gains PATCH+DELETE /spend/txs/:id (editing and deleting a
    // record), POST /spend/slips/read (reads a slip photo without storing it),
    // and GET+POST /spend/categories (a member's own categories were being
    // stored and never handed back). All five are Firebase-authenticated
    // member routes behind the same product-access allowlist as the rest of
    // spend — no new controller, no new public surface.
    // +0 controllers / +1 path / +1 total / +1 PUBLIC 2026-08-31: GET
    // /user/referrer/:code, the card an invited friend sees before they have an
    // account — which is why it cannot be authenticated. It is the only pre-auth
    // read of another member's row in the API, so it returns username and avatar
    // and nothing else, refuses disabled accounts, rejects junk before it reaches
    // Mongo, and is rate-limited at 20/min because six characters is short enough
    // to try at random. Founder-approved 2026-08-31; the projection is pinned by
    // referrer-card.spec.ts so widening it fails there too.
    // -0 controllers / -2 paths / -2 total / -2 public 2026-08-31: #2216
    // deleted POST /auth/send-otp and POST /auth/verify-otp (UserOtp door).
    // Live email codes remain POST /auth/email/request-otp +
    // POST /auth/email/verify-otp. Named fence below so a reintroduction
    // fails by route, not as `75 !== 77`.
    // +1 controller / +1 path / +1 total / +1 role_gated 2026-09-01: #2258
    // GET /admin/affiliate/involve-quota (viewer). Rolling Involve mint
    // consumption must be visible before rationing exists.
    // +1 controller / +2 paths / +2 total / +2 role_gated 2026-09-01: #2257
    // GET /admin/affiliate/catalog-coverage (viewer) and POST
    // /admin/affiliate/sync-offers (superadmin). Catalogue sync runs on the
    // API process so publisher credentials on gogocash-api actually fire.
    // +2 paths / +2 total / +2 public 2026-09-02: sponsor quests.
    // GET /point/quests-live and GET /point/quest-task-catalog/:questId.
    // Both are rate-limited and read-only. Until now the customer surface
    // asked for THE active quest and the server picked the only one; a
    // sponsor quest runs alongside the monthly campaign and can only be
    // opened by id. The by-id catalogue resolves LIVE quests only, so a
    // draft or a closed quest cannot be read through it.
    // +2 paths / +2 total / +1 public / +1 authenticated 2026-09-02: sponsor
    // quest leaderboards. GET /point/quest-leaderboard/:questId (public,
    // PII-stripped) and GET /point/quest-rank/:questId (authenticated). Their
    // dated siblings answer "the quest covering these dates" and are pinned to
    // GGQ, which stopped being a single answer once a sponsor quest could run
    // alongside the monthly campaign. Both resolve LIVE quests only.
    // +1 controller / +3 paths / +4 total / +2 authenticated / +2 public
    // 2026-09-02: rewarded-ad SSV (#2312). POST /ads/rewarded/permit and
    // GET /ads/rewarded/status are Firebase + terms + rate-limit.
    // GET+POST /ads/rewarded/ssv are public (RateLimit only); ECDSA SSV
    // verification is the authority, not a client JWT. Kill switch
    // 2026-09-03: Involve conversion reconciliation backstop (#2092).
    // GET /tasks/reconcile-conversions/:id is role-gated (superadmin) / internal key.
    // +1 path / +1 total / +1 role_gated
    // 2026-09-05: Mongo readiness probe (#2453). GET /health/ready is public,
    // like the /health liveness probe next to it — a monitor must be able to
    // reach it without credentials. It reports reachability only, never data.
    // +1 path / +1 total / +1 public
    // +0 controllers / +1 paths / +1 total / +1 authenticated 2026-09-06:
    // GoGoSpend gains GET /spend/months (historical recorded months with per-month
    // totals for the summary card's month dropdown). Firebase-authenticated
    // behind AuthGuard + SpendAllowlistGuard — no new controller, no new public surface.
    // +2 controllers / +15 paths / +19 total / +1 public / +18 role_gated 2026-09-07:
    // GoGoQuest Sponsor MVP-E (#2464). SponsorAdminController
    // (/admin/sponsors/* — support+/approver+ role-gated) and SponsorGoController
    // (GET /go/{code} — OptionalFirebaseAuth + rate-limit → public).
    // Partner Connect POST /v1/partner/events lands later as MVP-S (#2467).
    // +0 controllers / +1 path / +1 total / +1 public 2026-09-08: GET
    // /robots.txt. Origin file so Cloudflare's managed `Allow: /` cannot leave
    // the API crawlable. No credentials, no data; Googlebot-specific Disallow.
    // +0 controllers / +1 path / +1 total / +1 role_gated 2026-09-09:
    // POST /withdraw/distribute-quest-rank at @Roles('superadmin'). Pays one
    // settled winner rank through the same fee-exempt quest conversion as
    // Create Reward, bound to the current leaderboard holder.
    // +1 controller / +3 paths / +3 total / +3 role_gated 2026-09-09:
    // AdminEmailsController GET /admin/emails/{members,catalog,ops-routing}
    // at @Roles('viewer') + notification:view. Members is access-logged;
    // catalog and ops-routing are read-only and never return the shared
    // mailbox address.
    // +0 controllers / +2 paths / +2 total / +1 public / +1 role_gated:
    // POST /admin/session/mcp/exchange (kill-switch 404 when off; Access JWT
    // exchange, same 401 for bad JWT vs unknown email) and
    // PATCH /admin/offer/:id/tracking (approver + brands:manage + @AdminMcpWrite).
    // +0 controllers / +2 paths / +3 total / +1 public / +2 role_gated
    // 2026-09-10: the referral programme. GET /point/referral-programme is
    // public because the referral card renders before sign-in and returns only
    // the offer a member is about to be shown; GET and PATCH
    // /point/admin-referral-programme are @Roles('superadmin'), the same bar as
    // the percentage those sentences describe.
    // +0 controllers / +1 path / +1 total / +1 role_gated
    // 2026-09-11: GET /admin/referrals/:friendId/receipt — why one referral
    // paid what it paid. @Roles('viewer'), the same bar as the list it opens
    // from: whoever can see the total can see the lines that made it. Read
    // only; it credits nothing.
    // +1 controller / +1 path / +1 total / +1 public 2026-09-11:
    // SponsorMissionsController GET /sponsor/missions/live (#2465) — public
    // Quest-board feed of live + badge-gated missions with /go codes only.
    // No destination_url; no Partner Connect events scaffold.
    // +0 controllers / +5 paths / +5 total / +5 role_gated 2026-09-11:
    // #2466 month-close CSVs + CPA create/submit-signoff/signoff under /admin/sponsors.
    // +0 controllers / +1 path / +1 total / +1 authenticated
    // 2026-09-11: GET /notifications/activity (#2302) — the member's own money
    // and account events. Same guard pair as the preference routes it sits
    // beside; the subject comes from the token, never from the query.
    // +1 controller / +1 path / +1 total / +1 public 2026-09-11:
    // SponsorPartnerEventsController POST /v1/partner/events (#2467) —
    // OpenQuok HMAC webhook (Bearer + X-Gogo-Signature), classified public
    // like RevenueCat / LINE / Messenger webhooks (self-auth on the service).
    // 2026-09-12: GET /admin/referrals/user/:userId — the Referrals tab on one
    // member's own profile (who invited them, the friends they invited, the
    // totals). `viewer`, the same bar as the /admin/referrals list it reads
    // through: it exposes nothing the list does not, under the same market and
    // country scope, and an operator who can see a total should be able to see
    // the rows behind it.
    // +0 controllers / +1 path / +1 total / +1 role_gated
    // 2026-09-13: GET /admin/referral-payouts — the payout ledger (#2605), the
    // only surface on the money this programme spends. `viewer`, the same bar
    // as the receipt it opens from: it describes money already paid and
    // changes nothing. Thailand-only, enforced in the service.
    // 2026-09-13: FIVE admin referral routes REMOVED (#2604) — GET and PUT
    // /admin/referral/config, PUT /admin/referrals/:id/approve and /reject, and
    // GET /admin/referrals/:userId/tree. Every one was dead: the config wrote a
    // singleton no engine read, approve/reject acted on a Point row nothing
    // creates any more and were handed user ids where a Point id was expected,
    // and the tree duplicated the member's own Referrals tab. Nothing in the
    // repo called any of them.
    // -0 controllers / -4 paths / -5 total / -5 role_gated
    //   (four paths, not five: the config GET and PUT share one.)
    // 2026-09-14: GET /admin/referral-insights — the five figures above the
    // Referral page (#2609): who is inviting, how many friends joined, how many
    // of them went on to shop, and what that has cost. `viewer`, the same bar as
    // every other read on that controller; it aggregates rows the list and the
    // payout ledger already show an operator and exposes no member the two of
    // them do not. Read only, Thailand-only, enforced in the service.
    // +0 controllers / +1 path / +1 total / +1 role_gated
    // 2026-09-15: GET /offer/public-coupons — the customer half of the coupon
    // catalogue (#2611). Brand coupons reached members in exactly one place, a
    // shop's own detail page, so anyone without a brand already in mind could
    // not find one. Unauthenticated, matching the existing public
    // `get-coupon-id/:offerId` beside it; it reuses that route's field
    // allowlist, eligibility rules and mapper, so it publishes no field that
    // was not already public. Not to be confused with the admin `get-coupon`.
    // +0 controllers / +1 path / +1 total / +1 public
    // 2026-09-15: POST /user/referral-link-open — the client reports that an
    // invite link was opened (#2739). Unauthenticated by necessity, since the
    // friend has no account yet; rate-limited on the same terms as the landing
    // card beside it, and it answers with a constant so a caller cannot learn
    // whether a code exists. It replaces a write that hung off the card GET,
    // which counted auth-screen mounts rather than opens and could not see the
    // `liff_state` shape at all.
    // +0 controllers / +1 path / +1 total / +1 public
    // Then POST /user/referral-share — a member reporting that they SENT their
    // invite link (+1 path, +1 total, +1 authenticated). Authenticated rather
    // than public, unlike the landing beacon beside it: the sender is a member
    // and is resolved from the bearer, never from the body.
    // Then POST /user/referral-step — a friend reporting how far they got
    // through an invitation (+1 path, +1 total, +1 public). Public for the same
    // reason as the landing beacon: the steps worth measuring are the ones
    // taken BEFORE an account exists. Safety is the step allow-list, not a
    // guard — a caller cannot claim anybody became a member.
    // Then GET /admin/referral-funnel — where an invited friend stops, for the
    // admin screen (+1 path, +1 total, +1 role_gated). `viewer`, like every
    // other read on that controller.
    // Then GET and DELETE /user/referral-view — what we still hold about a
    // visitor's invite landings, and a way to be rid of it before the 90 days
    // are up (+1 path shared by both methods, +2 total, +2 public). Public for
    // the same reason as the beacons that wrote the rows: the person asking has
    // no account. Identity comes off the consent header, so a caller can only
    // ask about and delete what their own device wrote.
    // Then GET /admin/referrals/:friendId/journey — how one invited friend got
    // here, beside the receipt that says what they earned (+1 path, +1 total,
    // +1 role_gated). `viewer`, and it names no one the receipt does not.
    // Then the missing-inviter claim (C3/A3), four routes over three paths:
    // POST and GET /user/referral-claim, where a member says somebody invited
    // them and reads where that stands (+1 path, +2 total, +2 authenticated —
    // the claimant is read from the bearer, never the body); GET
    // /admin/referral-claims, the queue (+1 path, +1 total, +1 role_gated,
    // `viewer`); and POST /admin/referral-claims/:claimId/decide (+1 path, +1
    // total, +1 role_gated). The decide route is `approver` rather than
    // `viewer` — the only route on that controller above it — because it is the
    // one that changes who a member's future bonuses belong to. It still pays
    // nobody: approval writes `User.referred_by`, so the inviter earns from the
    // friend's NEXT approved conversion and settled purchases stay settled.
    // "Who invited you?" adds POST /user/referral-inviter (+1 path, +1 total,
    // +1 authenticated). It is the friend's own answer, and the counterpart to
    // POST /user/referral-claim above it: that one has the inviter name a
    // friend who is never asked, this one has the person with nothing to gain
    // say who invited them. Authenticated rather than role-gated because the
    // caller is an ordinary member answering about their own account — the
    // friend comes from the bearer, never the body, or it would be a route for
    // naming inviters onto other people's accounts.
    // The unpaid referral ledger adds GET /admin/referral-unpaid (+1 path, +1
    // total, +1 role_gated, `viewer`). It is the mirror of referral-payouts
    // beside it and reads the same money at the same bar: that list only ever
    // shows bonuses that WERE paid, so an inviter who was never paid appears
    // nowhere and support cannot tell a correct zero from a payment that
    // broke. Read-only — it names what is owed and pays nothing.
    // 2026-09-26: Play Integrity v1 adds POST /play-integrity/challenge (+1
    // controller, +1 path, +1 total, +1 authenticated). Firebase-authenticated,
    // Terms-classified `essential` and rate limited per member: it mints the
    // single-use nonce an Android token is bound to, and answers
    // `{ enabled: false }` while PLAY_INTEGRITY_MODE is off. The guard it feeds
    // (PlayIntegrityGuard) is supplemental on the seven withdraw money routes,
    // so their classification is unchanged.
    // Missing-conversion partner hand-off adds PUT
    // /admin/missing-orders/{id}/submit and PUT .../{id}/unsubmit (+2 paths,
    // +2 total, +2 role_gated, `support` + brands:manage like a case note).
    // They move a claim between New and Submitted and pay nothing.
    // #3523 adds GET /admin/withdraw-summary (+1 path, +1 total, +1 role_gated).
    // 2026-10-16: the native admin app is retired, so POST
    // /admin/session/native/{login,refresh,logout} are deleted (-3 paths,
    // -3 total, -3 public). The web cookie routes above are unchanged.
    // Impact bulk attach adds POST /brand/bulk-attach-tracking/{preview,commit}
    // (+2 paths, +2 total, +2 role_gated, superadmin).
    // Saved shops and saved products (design mix) add SavedController: GET
    // /saved/shops, PUT and DELETE /saved/shops/{shopId}, GET /saved/products,
    // PUT and DELETE /saved/products/{ref} (+1 controller, +4 paths, +6 total,
    // +6 authenticated). Member routes behind Firebase auth, Terms
    // `current_required` and a per-member rate limit.
    // In-app support chat + "GoGoCash updates" (v2 #2851, ported without the
    // channel-usage card) add 13 routes on 12 paths (+2 controllers, +12
    // paths, +13 total, +8 authenticated, +5 role_gated), each named in the
    // two tests below:
    //   CampaignUpdatesController (+1 controller) — the member's own
    //     "GoGoCash updates" feed. GET /notifications/updates, GET .../summary,
    //     GET .../{campaignId} and POST .../read: FirebaseAuthGuard +
    //     TermsAcceptanceGuard + RateLimitGuard, the subject from the token and
    //     never a user id in the route (+4 authenticated).
    //   POST /admin/notification-campaigns/{id}/approve — `approver` +
    //     `notification:approve`; the second-admin sign-off (+1 role_gated).
    //   POST /admin/notification-campaigns/{id}/retract — `support` +
    //     `notification:manage`, like cancel beside it (+1 role_gated).
    //   SupportChatController (+1 controller) — the member's own in-app
    //     support thread. GET /support/chat, GET and POST
    //     /support/chat/messages (one path) and POST /support/chat/read:
    //     FirebaseAuthGuard + TermsAcceptanceGuard + RateLimitGuard, keyed on
    //     the token's user and never a thread or user id in the route
    //     (+3 paths, +4 authenticated).
    //   POST /admin/customer-inbox/{threadId}/close, .../read and .../mute —
    //     `support` + `inbox:manage`, like send beside them (+3 paths,
    //     +3 role_gated). Mute pauses the member's in-app sends for at most
    //     30 days (403 SUPPORT_CHAT_PAUSED), market-scoped, audited with ids.
    // v2 Home engagement (gogocash-v2 #2860 + #2892, design-mix port) adds 13
    // routes on 10 paths (+6 controllers, +10 paths, +13 total, +4 public,
    // +2 authenticated, +7 role_gated), each named with its guards in the
    // test below. Every public one is display data behind a fail-closed
    // switch read per request:
    //   DailyCheckinController (+1 controller), Terms-classified
    //     `current_required` (claiming needs the latest Terms, 428 otherwise).
    //     DailyCheckinEnabledGuard runs first on all three, so each answers
    //     404 DAILY_CHECKIN_DISABLED while DAILY_CHECKIN_ENABLED is off, before
    //     any auth. GET /rewards/daily-checkin and POST .../claim then run
    //     FirebaseAuthGuard + TermsAcceptanceGuard + RateLimitGuard, the member
    //     from the token (+2 authenticated); GET .../schedule, the guest
    //     preview, is rate limited 60/min (+1 public).
    //   HomeFeedController (+1 controller, on OfferModule ahead of
    //     OfferController) — GET /offer/home-feed, rate limited 60/min; 200
    //     `{items:[],nextCursor:null,snapshotAt:null}` while HOME_FEED_ENABLED
    //     is off (+1 public).
    //   FlashSaleController (+1 controller) — GET /flash-sale/current, rate
    //     limited 60/min; 200 `{status:'none',serverNow,campaign:null}` while
    //     FLASH_SALE_ENABLED is off (+1 public).
    //   FlashSaleAdminController (+1 controller) — GET /admin/flash-sales at
    //     `viewer` + banner:view; POST, PUT /{id} and DELETE /{id} at `support`
    //     + banner:manage (+2 paths, +4 role_gated). Reachable while the switch
    //     is off, so a campaign can be seeded first (v2's pattern).
    //   FloatingWidgetController (+1 controller) — GET /floating-widget, rate
    //     limited 60/min; 200 `{widget:null}` while FLOATING_WIDGET_ENABLED is
    //     off (+1 public).
    //   FloatingWidgetAdminController (+1 controller) — GET /{market} at
    //     `viewer` + banner:view; PUT /{market} and POST /media at `support` +
    //     banner:manage (+2 paths, +3 role_gated).
    // +1 controller / +7 paths / +7 total / +7 public 2026-10-18: ShareController
    // smart links. GET /share/{q,s,i}/{id} are the Open Graph pages a chat
    // app's crawler reads before the visitor is redirected into the app;
    // GET /share/og/{q,s}/{file}, /share/og/i.png and /share/og/generic.png
    // are their images. Public by necessity — a link preview is fetched by
    // LINE, Messenger and Facebook, never by a member — rate limited, and
    // they publish only fields the public quest and offer reads already do.
    // 2026-10-20: #3681 ports #2882: TrackingLinksController (+1 controller)
    //   with GET /admin/tracking-links (+1 path, +1 total, +1 role_gated):
    //   `viewer` + RateLimitGuard like withdraw-all, market-scoped, every
    //   read audited as tracking_link.list_viewed.
    // 2026-10-20: #2850 port (archive b15fe6897) adds BrandPagesController
    //   at /admin/brand-pages: GET list, GET /{brandId}/{country}, PATCH
    //   /{brandId}/{country} and PUT /{brandId}/{country}/main-link (+1
    //   controller, +3 paths, +4 total, +4 role_gated). Reads are `viewer`;
    //   writes are `superadmin`, the same bar as the offer update they save
    //   through. Admin only; nothing customer-facing.
    // 2026-10-20 (#3665): POST /auth/reauth/phone (+1 path, +1 total,
    //   +1 authenticated). Firebase + terms + per-member rate limit; proves
    //   the current phone with a fresh code and returns a single-use proof
    //   that POST /auth/firebase needs before a different number replaces it.
    // 2026-10-20: #2875 port (archive ad6d205a5) adds BrandGroupingController
    //   (+1 controller) with GET + POST /admin/brand-grouping, POST
    //   /admin/brand-grouping/preview and POST /admin/brand-grouping/{id}/undo
    //   (+3 paths, +4 total, +4 role_gated). All `superadmin`, no catalog
    //   permission.
    // 2026-10-20: #2875 port (archive 16a0ff0e5) adds GET
    //   /brand/{id}/delete-warnings (+1 path, +1 total, +1 role_gated),
    //   `support` with brands:manage like DELETE /brand/{id}. Read only: it
    //   warns that a brand emptied by a grouping move can no longer be
    //   restored exactly by that grouping's Undo.
    // 2026-10-20: #2889 port (archive 568ec3a6b) adds
    //   AdminMoneyOperationsController (+1 controller) at
    //   /admin/money-operations with 8 routes on 8 paths (+8 total, +8
    //   role_gated), each named in the test below: held conversions,
    //   contested MyCashback ownership and the Involve refresh from partner.
    //   Every write is preview, confirm, idempotent apply; HQ-only; audited.
    // 2026-10-20: #2835 port (archive 60682b48b) adds ShopLinksController
    //   (+1 controller) at /admin/shop-links: GET and POST /, GET
    //   /programmes, GET and PATCH /{id} (+3 paths, +5 total, +5
    //   role_gated). Reads are `viewer`; writes are `superadmin` with no
    //   catalog permission, like the brand pages. Admin only; nothing
    //   customer-facing reads shop links yet.
    // 2026-10-20: #2835 port (archive 52ca3b5e2) adds POST
    //   /admin/shop-links/xtra-import and POST
    //   /admin/shop-links/xtra-import/preview (+2 paths, +2 total, +2
    //   role_gated), both `superadmin`. Preview writes nothing; apply needs
    //   the preview's plan_hash and confirm: true.
    // 2026-10-20 (#3664): change email. POST /auth/reauth/email and POST
    //   /auth/reauth/password (step 1: a code to the current email, or the
    //   account's password, for a single-use proof) and POST /auth/email/change
    //   (step 3: spends the proof with a code to the new email). +3 paths,
    //   +3 total, +3 authenticated; Firebase + terms + per-member rate limit.
    // 2026-10-28 (#3670): POST /auth/reauth/add-phone (+1 path, +1 total,
    //   +1 authenticated). Step 1 of adding a first phone: a fresh password or
    //   main Facebook sign-in, or a code to the account's email, earns a
    //   single-use phone_add proof. Firebase + terms + per-member rate limit.
    // 2026-10-29 (#4417): POST /auth/reauth/add-sign-in (+1 path, +1 total,
    //   +1 authenticated). Step 1 of adding any sign-in method: the same
    //   proofs as add-phone, each issued for one add route by `purpose`.
    //   Firebase + terms + per-member rate limit.
    // 2026-10-29 (#3670 slice 2c): POST /auth/reauth/minipay-nonce (+1 path,
    //   +1 total, +1 authenticated). A single-use SIWE nonce bound to the
    //   member, its main MiniPay wallet and one add purpose, for the MiniPay
    //   "prove it's you". Firebase + terms + per-member rate limit.
    // 2026-10-20: #2842 port (archive 266df73ec) adds GET
    //   /offer/admin/category/list (+1 path, +1 total, +1 role_gated) at
    //   `viewer`. The public GET /offer/get-category/list now returns only
    //   { _id, name, icon_key?, image? }; the admin console reads the full
    //   record (revision, lifecycle, banner) from this admin route instead.
    // 2026-10-20 (#2885, ports #2886): FeatureStatusController (+1
    //   controller) with GET /admin/feature-status (+1 path, +1 total,
    //   +1 role_gated): `viewer`; booleans and fixed copy only, never a
    //   variable's value.
    // 2026-10-20 (#2885, ports #2907): POST /involve/import-offer (+1 path,
    //   +1 total, +1 role_gated): `superadmin` audited write that imports
    //   one Involve-approved brand as a hidden review draft.
    // 2026-10-21 (#3103, ports archive 263a81d03): POST
    //   /admin/money-operations/claim-attach/preview and POST
    //   /admin/money-operations/claim-attach (+2 paths, +2 total, +2
    //   role_gated), both `approver` + conversion:manage like the held
    //   release, HQ-only. Attaches the member who filed a missing-order claim
    //   to one held `unattributed_manual_link` Involve row; preview, confirm,
    //   idempotent apply. Mints nothing.
    // 2026-10-21 (#3115): PUT /admin/missing-orders/{id}/approve and PUT
    //   .../{id}/reject are deleted (-2 paths, -2 total, -2 role_gated). Owner
    //   decision 2 Oct 2026: admin never decides a claim; the partner's own
    //   record does, through MissingOrderPartnerRecordSync.
    // 2026-10-21 (#3131, ports archive ab0a800d3):
    //   RejectionReasonsAdminController (+1 controller) with GET
    //   /admin/rejection-reasons/unmapped (`viewer`) and POST
    //   /admin/rejection-reasons/map (`approver` + conversion:manage) (+2
    //   paths, +2 total, +2 role_gated), both HQ-only. The team list of
    //   partner notes the rules could not sort into a reason type.
    // 2026-11-01 (#4201 BE-15): GET /admin/rejection-reasons/mapped on the
    //   same controller (+1 path, +1 total, +1 role_gated). `viewer`,
    //   HQ-only. Saved note→type rows for the redesign Rejection notes page.
    // 2026-11-01 (#4246 BE-14): GET /point/admin-quest/{id}/live-scoring on
    //   PointController (+1 path, +1 total, +1 role_gated). `viewer`. Quest
    //   home live-scoring flag; same 400/404/503 words as score-status.
    // 2026-10-21 (#3132, ports archive d2bb9ff1a): UniversalSearchController
    //   (+1 controller) with GET /admin/universal-search (+1 path, +1 total,
    //   +1 role_gated). `viewer` plus conversion:view, users:view,
    //   withdraw:view and brands:view, rate limited, country-scoped and
    //   access-logged as universal_search.viewed. Read only.
    // 2026-10-21 (#3112 S4): GET /admin/offer/{id}/member-rate-check (+1
    //   path, +1 total, +1 role_gated) at `viewer` + brands:view, country
    //   scoped. Read only: the member-rate rule (partner x 70%, cut) for the
    //   brand page warning.
    // 2026-10-21 (#2587, ports archive a5b70712d): POST /golink/preview
    //   goes behind GoLinkPreviewSignInGuard, which runs FirebaseAuthGuard +
    //   TermsAcceptanceGuard only while GOLINK_PREVIEW_REQUIRE_SIGNIN is the
    //   literal `1` (read per request). The inventory is static metadata and
    //   cannot read the flag, so the route stays counted `public`, its
    //   default (flag unset) and the conservative answer. No count moves.
    // 2026-10-21 (#3130 slice C, ports archive d678c1afd):
    //   UntaggedOrdersAdminController (+1 controller) with GET
    //   /admin/untagged-orders/weekly (+1 path, +1 total, +1 role_gated):
    //   `viewer`, HQ-only in the controller. Counts of orders with no member
    //   tag per shop per Bangkok ISO week; no order number, no member. Read
    //   only.
    // 2026-11-01 (#4955): GET+PATCH /admin/untagged-orders/settings on the
    //   same controller (+2 paths); GET held-conversion-rules and POST
    //   partner-refresh/preview|apply on money-operations (+3 paths).
    // 2026-10-21 (#3130 slice D): ProgrammeRulesController (+1 controller)
    //   with GET /admin/programme-rules/report, GET and POST
    //   /admin/programme-rules/offer/{offerId} (+2 paths, +3 total, +3
    //   role_gated). Reads are `viewer` + brands:view, country scoped; the
    //   POST appends an operator's dated rules record, `superadmin`, audited.
    // 2026-10-21 (#3112, accept this list): PartnerListsController (+1
    //   controller) with GET /admin/partner-lists (`viewer`, list sizes and
    //   dates only), POST /admin/partner-lists/{source}/accept/preview and
    //   POST /admin/partner-lists/{source}/accept (both `superadmin`, no
    //   permission below it, HQ-only, audited) (+3 paths, +3 total, +3
    //   role_gated).
    // 2026-10-24 (#3503): PUT /admin/missing-orders/{id}/unsubmit and PUT
    //   .../{id}/assign are deleted (-2 paths, -2 total, -2 role_gated).
    //   Owner decision 15 Oct 2026: Submit is one-way and recorded in admin
    //   activity, and nobody is assigned a claim.
    // 2026-10-24 (#3477): MemberActivityController (+1 controller) with GET
    //   /admin/members/{userId}/activity (+1 path, +1 total, +1 role_gated).
    //   `viewer`, country-scoped like list-check-admin, access-logged as
    //   member.activity_viewed. Read only; stores nothing new.
    // 2026-10-29 (#4069 S1c): GET /admin/members/{userId}/billing on the same
    //   controller (+1 path, +1 total, +1 role_gated). `viewer`, the same
    //   member lookup and country scope as the activity read, access-logged
    //   as member.billing_viewed, not MCP-allowlisted. Read only: the
    //   member's GoGoPass billing ledger rows and trial use.
    // 2026-10-30 (#4363, BE-05): MemberLookupController (+1 controller) with
    //   GET /admin/members/lookup (+1 path, +1 total, +1 role_gated).
    //   `viewer` on the guard with no permission list, so a custom role is
    //   refused; the handler admits support and up and the built-in
    //   Accountant. Rate limited per admin, country scoped, access-logged as
    //   member.lookup_viewed, not MCP-allowlisted. Read only: one member by an
    //   exact email, phone number or member ID.
    // 2026-10-30 (#3113 slice 2): AccountClosurePayoutController (+1
    //   controller) with GET /withdraw/account-closure-payout (+1 path, +1
    //   total, +1 authenticated). Firebase + terms like POST /withdraw/check,
    //   `essential`, and like the member's other withdraw reads not rate
    //   limited. Read only: the member's own closure payout plan for the
    //   app's "withdraw first" step (balance, minimum, reason, bank last 4).
    // 2026-10-31 (#3981): PATCH /brand/{id}/switch on BrandController (+1
    //   path, +1 total, +1 role_gated). `support` with brands:manage and the
    //   admin's markets, like DELETE /brand/{id}. Switches a brand off with a
    //   required reason (its programs that were on are hidden and recorded)
    //   or back on (exactly those programs are shown again); each switch is
    //   one admin activity event. Not MCP-allowlisted.
    // 2026-11-01 (#4209, BE-10): AdminGoGoPassController (+1 controller)
    //   with GET /admin/gogopass, GET /admin/gogopass/members and GET
    //   /admin/gogopass/members/{userId} (+3 paths, +3 total, +3
    //   role_gated). All `viewer`, country scoped, not MCP-allowlisted, no
    //   rate limit (no email or phone in any row). The list and the member
    //   read are access-logged as gogopass.members_viewed and
    //   gogopass.member_viewed; the summary is counts only. Read only: the
    //   GoGoPass pilot members, their fee waivers and Quest bonus points.
    // 2026-11-01 (#4336 slice A, BE-09): MemberMergeController (+1
    //   controller) with GET /admin/member-merges/preview and POST
    //   /admin/member-merges (+2 paths, +2 total, +2 role_gated). Both
    //   `superadmin` on the handler, not MCP-allowlisted. The preview is
    //   country scoped and access-logged as member.merge_preview_viewed; read
    //   only. The write is a stub behind MEMBER_MERGE_ENABLED (403 while off,
    //   501 while on) that reads and moves nothing until slice B.
    // 2026-11-07 (#5708 S18 slice 1): GET /admin/dashboard/numbers on
    //   DashboardController (+1 path, +1 total, +1 role_gated). `viewer`,
    //   country scoped (no head-office fallback), MCP-readable
    //   (@AdminMcpRead, the WebMCP tool get_dashboard_numbers), the WebMCP
    //   agent budget and 60 a minute, access-logged as
    //   dashboard.numbers_viewed. Read only: the insights members,
    //   conversions and withdrawal queue, cut down.
    // 2026-11-07 (#5796 slice 2): AdminLookupController (+1 controller) with
    //   POST /admin/lookup (+1 path, +1 total, +1 role_gated). `viewer` plus
    //   conversion:view, users:view, withdraw:view and brands:view, as the
    //   universal search. A POST so the typed search stays out of request
    //   addresses; 60 a minute per admin, country scoped, access-logged as
    //   admin_lookup.viewed, not MCP-allowlisted. Read only: members by name,
    //   email or phone (masked), records by order number or ID, 10 of each.
    // 2026-11-08 (#5862 P-L4): POST /admin/universal-search on
    //   UniversalSearchController (+1 total, +1 role_gated; same path, same
    //   controller). The linked search with the text in the body, so its
    //   typed email or phone stays out of its request address. `viewer` plus
    //   conversion:view, users:view, withdraw:view and brands:view, as the
    //   GET, which stays for older admin builds; one shared budget of 60 a
    //   minute per admin, country scoped, access-logged as
    //   universal_search.viewed, not MCP-allowlisted. Read only.
    // 2026-11-15 (#6498): PATCH /admin/offer/{id}/upsize on AdminController
    //   (+1 path, +1 total, +1 role_gated). The brand page's upsize-only save:
    //   `support` plus brands:manage, so any admin who manages brands sets up
    //   an upsize. Upsize fields only (anything else is refused); the base
    //   commission, max cap and tracking link stay on update-offer, superadmin.
    expect(inventory.counts).toEqual({
      // main after #2466+#2302: 537/81/463/86/120. #2467 adds POST
      // /v1/partner/events (+1 controller, +1 path, +1 total, +1 public).
      // +1 controller / +3 paths / +4 total / +4 role_gated 2026-10-20 (#2608):
      // ReferralAttributionRepairController. GET (history, `viewer`) and POST
      // (apply) /admin/referrals/{friendId}/attribution-repairs, POST
      // .../preview (`viewer`, writes nothing) and POST
      // /admin/referral-attribution-repairs/{repairId}/undo. Apply and undo
      // were `approver`; since 2026-10-28 (#2608, founder decision D17) both
      // are `superadmin`. Still role_gated, so no count moved.
      // +1 controller / +3 paths / +4 total / +4 role_gated 2026-10-20 (#2850
      // port): BrandPagesController, described above.
      // +1 path / +1 total / +1 authenticated 2026-10-20 (#3665):
      // POST /auth/reauth/phone, described above.
      // +1 controller / +3 paths / +4 total / +4 role_gated 2026-10-20 (#2875
      // port): BrandGroupingController, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-20 (#2875 port): GET
      // /brand/{id}/delete-warnings, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-20 (#2586 port, archive
      // ed1f12e5a): GET /point/quest-tasks/{questId}/referral-earnings,
      // `viewer` under the insights route's country scope. Read only.
      // +1 controller / +8 paths / +8 total / +8 role_gated 2026-10-20
      // (#2889 port): AdminMoneyOperationsController, described above.
      // +1 controller / +3 paths / +5 total / +5 role_gated 2026-10-20 (#2835
      // port): ShopLinksController, described above.
      // +2 paths / +2 total / +2 role_gated 2026-10-20 (#2835 port): the
      // shop-link Xtra import preview and apply, described above.
      // +3 paths / +3 total / +3 authenticated 2026-10-20 (#3664): the three
      // change-email routes, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-20 (#2842 port): GET
      // /offer/admin/category/list, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-20 (#2885):
      // FeatureStatusController, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-20 (#2885): POST
      // /involve/import-offer, described above.
      // +2 paths / +2 total / +2 role_gated 2026-10-21 (#3103): the
      // claim-attach preview and attach, described above.
      // -2 paths / -2 total / -2 role_gated 2026-10-21 (#3115): the missing-
      // order approve and reject routes, described above.
      // +1 controller / +2 paths / +2 total / +2 role_gated 2026-10-21
      // (#3131): RejectionReasonsAdminController, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-21
      // (#3132): UniversalSearchController, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-21 (#3112 S4): GET
      // /admin/offer/{id}/member-rate-check, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-21
      // (#3130): UntaggedOrdersAdminController, described above.
      // +1 controller / +2 paths / +3 total / +3 role_gated 2026-10-21
      // (#3130 slice D): ProgrammeRulesController, described above.
      // +1 controller / +3 paths / +3 total / +3 role_gated 2026-10-21
      // (#3112 accept this list): PartnerListsController, described above.
      // -2 paths / -2 total / -2 role_gated 2026-10-24 (#3503): the
      // missing-order unsubmit and assign routes, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-24 (#3962): GET
      // /admin/fee-rate-history, `viewer` like get-fee-rate. The fee change
      // history, newest first, read from the admin activity log. Read only.
      // +1 path / +1 total / +1 role_gated 2026-10-24 (#3479): GET
      // /admin/wallets/{userId}/freeze-log, `viewer`, country scoped like the
      // other wallet reads. Read only: one member's freeze and unfreeze rows.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-24
      // (#3477): MemberActivityController, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-24
      // (#3483): RewardsController with GET /admin/rewards, `viewer`,
      // geo-scoped like the wallet reads. Read only: the server-side Rewards
      // and compensation history. Counts are origin/main after #3477
      // (641/106/554/100/145/389) plus that one route.
      // -4 public / +4 internal 2026-10-25 (security decision 05): POST
      // /admin/login, /admin/accept-invite, /admin/forgot-password and
      // /admin/reset-password carry AdminForwarderGuard, so they classify as
      // internal, not public. Total, paths and controllers do not move.
      // +1 path / +1 total / +1 role_gated 2026-10-27 (#3960): GET
      // /admin/activity/export, `support` (a bulk export, like the transactions
      // export), not MCP-allowlisted, rate limited, country scoped like the
      // list, and access-logged as activity.exported. Read only.
      // +1 path / +1 total / +1 authenticated 2026-10-28 (#3670):
      // POST /auth/reauth/add-phone, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-28 (#4066): POST
      //   /withdraw/delete-user-data, `superadmin`. It starts the member flow's
      //   30-day account deletion and writes one admin activity event in the
      //   same transaction.
      // +1 controller / +1 path / +1 total / +1 public 2026-10-28 (#2835):
      //   ShopLinksMemberController with GET /shop-links. Public like GET
      //   /explore/shops: the brand page is public, it returns no member
      //   data, and it answers { shops: [] } with no read while
      //   SHOP_LINKS_MEMBER_ENABLED is off.
      // +1 controller / +1 path / +2 total / +2 internal 2026-10-29 (#3111
      //   slice 2): ImpactController with GET and POST /impact/postback,
      //   behind ImpactPostbackTokenGuard (fail-closed IMPACT_POSTBACK_SECRET)
      //   and RateLimitGuard, like the other partner postbacks. Closed (503)
      //   unless ENABLE_IMPACT_CONVERSION_INGESTION=true and the Impact gate.
      // +1 controller / +2 paths / +3 total / +3 role_gated 2026-10-29 (#3133
      //   B4): TrackingTestOrdersAdminController, the admin test-order log.
      //   GET /admin/tracking-test-orders (`viewer`), POST (`support`) and
      //   PATCH /admin/tracking-test-orders/{id}/result (`support`). HQ only,
      //   no member data, every write in the activity log.
      // +1 path / +1 total / +1 role_gated 2026-10-29 (#3106): GET
      //   /admin/offer/{id}/terms-history at `viewer` + brands:view, country
      //   scoped, like /admin/offer/{id}/member-rate-check. One brand's Max
      //   cap and member rate versions, newest first. Read only, not
      //   MCP-allowlisted.
      // +1 path / +1 total / +1 authenticated 2026-10-29 (#4417):
      //   POST /auth/reauth/add-sign-in, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-29 (#4069 S1c): GET
      //   /admin/members/{userId}/billing, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-29 (#3108 slice 3):
      //   GET /admin/money-operations/unclaimed, `viewer`, HQ-only, read only.
      //   The held untagged Involve orders with no member, and the missing-order
      //   claims that name their order numbers. Reads at most one page.
      // +1 path / +1 total / +1 authenticated 2026-10-29 (#3670 slice 2c):
      //   POST /auth/reauth/minipay-nonce, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-29 (#3133
      //   F2): ShopOrdersWatchAdminController, GET
      //   /admin/shop-orders-watch/runs (`viewer`, HQ only). The saved daily
      //   shop orders watch runs. Read only.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4177): GET
      //   /admin/rewards/summary, `viewer` and country scoped like GET
      //   /admin/rewards. The Rewards and compensation totals: this Bangkok
      //   month and year per currency and reward type. Read only, not
      //   MCP-allowlisted; members are counted, never listed.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4178): GET
      //   /admin/rewards/givers, `viewer`, geo scoped like GET /admin/rewards.
      //   The admins who gave a reward, for the Given by filter: ID and
      //   username only, never an email. Read only, not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-10-30
      //   (#4363): MemberLookupController, described above.
      // +2 paths / +2 total / +2 role_gated 2026-10-30 (#4361 slice 1): GET
      //   /admin/credit-scores/summary (`viewer`, country scoped like GET
      //   /admin/credit-scores) and GET /admin/customer-inbox/summary
      //   (`viewer` + inbox:view, country scoped like the inbox list). The
      //   BE-02 count summaries: counts only, read only, not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4361 slice 2): GET
      //   /admin/list-mycashback-users/summary, `viewer` with the list's rate
      //   limit, head office only like GET /admin/list-mycashback-users, and
      //   access-logged as usermycashback.summary_viewed. Counts only, read
      //   only, not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4361 slice 4): GET
      //   /admin/referral-payouts/summary, `viewer` and Thailand-only like GET
      //   /admin/referral-payouts. The Paid and Not paid counts of the
      //   ledger's rows and the paid total in THB. Read only, not
      //   MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4361 slice 6): GET
      //   /offer/admin/category/list/summary, `viewer` and MCP-readable like
      //   GET /offer/admin/category/list, and global like it (no country
      //   scope). Per listed category: its live brands and the live brands
      //   on its terms. Read only, no read row.
      // +1 path / +1 total / +1 role_gated 2026-10-30 (#4361 slice 5): GET
      //   /admin/withdraw-fee-coupons/summary, `viewer` like GET
      //   /admin/withdraw-fee-coupons, and Thailand-only like it since
      //   2026-10-31 (403 before any read; no count change). Live and Ended
      //   coupons, the uses this Bangkok month and the THB fee waived. Read
      //   only, no read row, not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 authenticated 2026-10-30
      //   (#3113 slice 2): AccountClosurePayoutController, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-31 (#3480): GET
      //   /admin/credit-scores/{userId}/history, `viewer` with the audit
      //   route's lookup and market scope. One member's credit score by
      //   Bangkok month, from creditscoreaudits. Read only, no read row, not
      //   MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-10-31 (#3981): PATCH
      //   /brand/{id}/switch, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-01 (#3890):
      //   FindCampaignController with POST /admin/find-campaign. `support` +
      //   brands:manage like POST /brand. Reads synced partner campaigns by
      //   pasted tracking link; Optimise cashback from one live lookup. No
      //   write, not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#3971): GET
      //   /admin/brand-pages/summary on BrandPagesController. `viewer` and
      //   market-scoped like GET /admin/brand-pages. Count frames by brand
      //   status and programme state, plus a brand count per country tab.
      //   Read only, not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#4201): GET
      //   /admin/rejection-reasons/mapped, described above.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#4246 BE-14): GET
      //   /point/admin-quest/{id}/live-scoring, `viewer`. The Quest home
      //   live-scoring flag (configured + mode + live). Same 400/404/503
      //   words as score-status; that Super Admin route keeps job counts.
      //   Read only, not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-01 (#4216):
      //   CategoryOrderController with PUT /admin/category-order. `support` +
      //   brands:manage and head office only, like PATCH
      //   /admin/update-category/:id. Writes Category.sort_order; one Platform
      //   activity per save. Not MCP-allowlisted.
      // +0 controllers / +1 path / +1 total / +1 role_gated 2026-11-01 (#4216):
      //   POST /admin/search/rules/clash-check on SearchController. `support` +
      //   brands:manage like createRule; market-scoped via the offer. Dry-run;
      //   no write, not MCP-allowlisted.
      // +4 paths / +5 total / +5 role_gated 2026-11-01 (#4955):
      //   GET /admin/money-operations/held-conversion-rules (`viewer`);
      //   GET+PATCH /admin/untagged-orders/settings share one path
      //   (`viewer` / `approver`+conversion:manage); POST
      //   partner-refresh/preview|apply. Apply fail-closed behind
      //   ADMIN_PARTNER_REFRESH_APPLY_ENABLED.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#4255): GET
      //   /admin/catalog/shops/slug-check on AdminCatalogController. `viewer`
      //   like GET /admin/catalog/shops. Shop link name availability for the
      //   redesign shops form; no personal data, not MCP-allowlisted.
      // +1 path / +3 total / +3 role_gated 2026-11-01 (#4262): POST
      //   /admin/roles and PUT|DELETE /admin/roles/{id} on AdminController.
      //   `superadmin` + adminUsers:manage. GET /admin/roles already counted.
      //   Unique path +1 is /admin/roles/{id}.
      // +1 controller / +3 paths / +3 total / +3 role_gated 2026-11-01
      //   (#4209): AdminGoGoPassController, described above.
      // +1 controller / +2 paths / +2 total / +2 role_gated 2026-11-01
      //   (#4336 slice A): MemberMergeController, described above.
      // +1 path / +1 total / +1 role_gated 2026-10-31 (#4361 slice 7a): GET
      //   /admin/market-availability/summary, `viewer` and MCP-readable like
      //   GET /admin/market-availability. Per country the list shows: the
      //   members, the sign-ups in 7 days and the withdrawals waiting for
      //   review, each admin its own countries only (403 for an assignment
      //   with no country). Read only, no read row.
      // +1 path / +1 total / +1 role_gated 2026-10-31 (#4361 slice 7b): GET
      //   /admin/product-access/summary, `viewer` like GET
      //   /admin/product-access, not MCP-allowlisted. Per product: the
      //   members in the countries where it is on, only for an admin who sees
      //   every one of those countries (403 otherwise). Read only, no read
      //   row.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#4364 BE-23): GET
      //   /admin/conversion-all/export on AdminController. `support` (a bulk
      //   export, like the transactions and Platform activity exports), 10 a
      //   minute, not MCP-allowlisted, country scoped like GET
      //   /admin/conversion-all with no head-office fallback, and
      //   access-logged as conversion.list_exported. Read only.
      // +1 path / +1 total / +1 role_gated 2026-10-31 (#4361 slice 8a): GET
      //   /admin/membership/users/summary, `superadmin` from the class like GET
      //   /admin/membership/users. Who left this Bangkok month and who was
      //   charged this month (null while the GoGoPass billing record is not
      //   recording), in the list's query and country scope. Read only, no
      //   read row, not MCP-readable.
      // +1 path / +1 total / +1 role_gated 2026-11-02 (#4232 BE-18): POST
      //   /admin/notification-campaigns/{id}/send-back, `approver` +
      //   notification:approve like approve beside it. Returns a waiting
      //   campaign to draft with the reviewer's note; one Platform activity
      //   entry. Not MCP-allowlisted. GET /admin/emails/members moves from
      //   `viewer` to `superadmin` (member emails are Super Admin only), so
      //   the classification counts do not change.
      // +1 path / +1 total / +1 role_gated 2026-11-01 (#4537): PUT
      //   /admin/brand-pages/{brandId}/{country}/order on
      //   BrandPagesController. `superadmin` like PUT .../main-link and
      //   market-scoped; moves one program to a place in a country's order
      //   (Primary, 2nd, 3rd …). Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-02 (#4361 slice 3): GET
      //   /admin/conversion-all/summary on AdminController, `viewer` and
      //   MCP-readable like GET /admin/conversion-all, with the list's own
      //   handler guards. The Pending, Approved and Rejected counts in the
      //   list's search, market and country scope. Counts only, read only,
      //   no read row.
      // +4 paths / +5 total / +5 role_gated 2026-11-02 (#4273 slice 1): POST
      //   /admin/customer-inbox/{threadId}/unread, .../following and
      //   .../alerts, and POST|DELETE .../block on AdminSupportInboxController.
      //   `support` + inbox:manage like send beside them, market-scoped (404
      //   outside the admin's markets), each answering 200. The v2 inbox's
      //   team flags and the in-app block with a reason; activity events keep
      //   ids and the reason's length only. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-02 (#3478, BE-25): GET
      //   /admin/members/{userId}/sign-ins on MemberActivityController.
      //   `viewer` like the billing read beside it, the same member lookup
      //   and country scope, access-logged as member.sign_ins_viewed (page
      //   numbers only, never the IP searched), not MCP-allowlisted. Read
      //   only: the member's sign-in log rows (MEMBER_SIGN_IN_LOG_ENABLED).
      // +1 controller / +3 paths / +3 total / +3 role_gated 2026-11-02
      //   (#4365 BE-26): AdminCountriesWithRegionsController with GET
      //   /admin/countries-with-regions (`viewer` like GET /admin/countries;
      //   country names by region), GET /brand/shop-slug-check (`viewer` like
      //   the catalog shop slug check; reads one _id) and PUT
      //   /brand/{id}/countries (`support` + brands:manage like PATCH
      //   /brand/{id}, market-scoped, one Platform activity event per change).
      //   Not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-03 (#3504 S1):
      //   RewardGiveController with POST /admin/rewards/give, `superadmin`
      //   with @MoneyApproval() like POST /withdraw/create-conversion-reward.
      //   X-Expected-Admin-Id, the REWARD_BATCH_ENABLED switch, the
      //   idempotency index and head office are checked in the handler and
      //   the service. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-03 (#3504 S2b): POST
      //   /admin/rewards/scheduled/{id}/cancel, a second handler on
      //   RewardGiveController (controllers unchanged). `superadmin` with
      //   @MoneyApproval() like the give; X-Expected-Admin-Id and head office
      //   are checked in the handler and the service. No switch: it only
      //   stops a later payout. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-03 (#4971, BE-19): GET
      //   /admin/referral-funnel/journeys on ReferralsController. `viewer`
      //   and Thailand only like GET /admin/referral-funnel, rate limited and
      //   access-logged like GET /admin/referrals (referral.invite_code_searched:
      //   the count, the friends' ids and the inviter's, never the code), not
      //   MCP-allowlisted. Read only: the journeys of the friends who opened
      //   one code before joining.
      // +2 paths / +2 total / +2 role_gated 2026-11-03 (#5211 PR 2): POST
      //   /admin/money-operations/involve-reread-ids/preview and .../apply on
      //   AdminMoneyOperationsController (controllers unchanged). `approver` +
      //   conversion:manage, the floor of the single-ID re-read page 22's IDs
      //   box used before; head office only and off while
      //   INVOLVE_RECONCILIATION_ENABLED=false, both in the service. The
      //   apply re-reads up to 20 Involve IDs through runApply with a reason
      //   and a request id. Not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-04 (#5486
      //   slice B): BrandMatchController with POST /admin/brand-match.
      //   `support` + brands:manage like POST /admin/find-campaign. Per
      //   country of a Find campaign, our matching brands with a reason and
      //   a Recommended pick, and the Create new duplicate check by the same
      //   rule; the admin's markets followed. Read only: no write, no
      //   activity entry, not MCP-allowlisted.
      // +1 controller / +2 paths / +2 total / +2 role_gated 2026-11-04
      //   (#5486 slice C): BrandJoinController with POST /admin/brand-join
      //   and POST /admin/brand-join/{id}/undo. `superadmin`, no catalog
      //   permission, like brand grouping; the admin's markets followed.
      //   Writes the program's brand_id only, with a Platform activity entry
      //   in the same unit (appendRequired); member data is not read, so no
      //   access-log entry. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-04 (#5484): POST
      //   /admin/rewards/key-release, a third handler on RewardGiveController
      //   (controllers unchanged). `superadmin` with @MoneyApproval() like the
      //   give; X-Expected-Admin-Id, head office and "never the admin who
      //   asked for the reward" are checked in the handler and the service.
      //   It voids a refused reward key that never paid and writes no money.
      //   Not MCP-allowlisted.
      // +1 controller / +4 paths / +7 total / +7 role_gated 2026-11-06 (#4273
      //   slice 2): AdminSupportInboxNotesController with GET|POST
      //   /admin/customer-inbox/members/{userId}/notes, DELETE
      //   .../members/{userId}/notes/{noteId}, GET|POST
      //   /admin/customer-inbox/saved-replies and PUT|DELETE
      //   .../saved-replies/{id}. Reads `viewer` + inbox:view like the chat
      //   list, writes `support` + inbox:manage like send. The notes routes
      //   are market-scoped (404 outside the admin's markets) and a notes
      //   read writes an access-log row (support_inbox.member_notes_viewed);
      //   saved replies are shared by the team and hold no member data, and
      //   their writes are head office only in the handler (founder 3B, 6
      //   Nov 2026: 403 GLOBAL_SETTING_COUNTRY_SCOPED), so no guard moves.
      //   Activity events keep ids and lengths only. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-06 (#5438 slice 3): PATCH
      //   /admin/offer/{id}/partner-currency on AdminController (controllers
      //   unchanged). `superadmin` like `update-offer/{id}`, scoped to the
      //   admin's markets (`assertOfferWritable`). Saves a held partner
      //   currency and the caps typed again in one write, with its terms
      //   version and an `offer.partner_currency.accepted` entry in the same
      //   unit on the integrity path. No member data, so no access-log entry.
      //   Not MCP-allowlisted.
      // No count change 2026-11-06 (#4273 slice 3): GET
      //   /admin/customer-inbox/summary keeps its tier, scope and guards, but
      //   is no longer counts only when searched: a searched view writes an
      //   access-log row (support_inbox.summary_viewed) with the kind and
      //   length of the search, the All count and the members whose chats it
      //   matched (at most 50), never the words. Without a search it writes
      //   none. Not MCP-allowlisted.
      // 2026-11-07 (#5724 slice 3.1): ResendWebhookController (+1
      //   controller) with POST /webhooks/resend (+1 path, +1 total, +1
      //   public). No Nest guard, like the LINE and Messenger webhooks: the
      //   service answers 503 unless RESEND_WEBHOOK_ENABLED is the literal 1
      //   and the secret is set, then 401 unless resend.webhooks.verify
      //   accepts the raw body and svix headers, before anything is read or
      //   written. Stores delivery outcomes on the two email ledgers only.
      // +1 path / +1 total / +1 role_gated 2026-11-07 (#5708 S18 slice 1):
      //   GET /admin/dashboard/numbers, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-10
      //   (#5708 S18 slice 2): WithdrawalDetailController with
      //   GET /admin/withdrawals/{id}. `viewer`, country scoped (a missing
      //   market counts as Thailand; no head-office fallback), MCP-readable
      //   (@AdminMcpRead, the WebMCP tool get_withdrawal_detail), the WebMCP
      //   agent budget and 60 a minute, access-logged as withdraw.detail_viewed.
      //   Read only: one parent withdrawal, money cut to 2 decimals, Bangkok
      //   days, no account number, name, phone, email, national id, address,
      //   slip or token.
      // +1 path / +1 total / +1 role_gated 2026-11-07 (#5723 slice 2.2): GET
      //   /admin/emails/templates/{key}/preview on AdminEmailsController
      //   (controllers unchanged). `viewer` + notification:view like the
      //   catalog, RateLimitGuard 30 a minute per admin (120 per address).
      //   Renders one catalog message through BrandedEmailRenderer from fixed
      //   sample values, never member data, so no market scope and no
      //   access-log row. Not MCP-allowlisted.
      // +1 path / +1 total / +1 role_gated 2026-11-07 (#5723 slice 2.4): GET
      //   /admin/members/{userId}/messages on MemberActivityController
      //   (controllers unchanged). `superadmin` on the handler, as the member
      //   emails on Campaigns (#4232 decision 2), so no custom role; the
      //   activity read's member lookup and country scope (403 outside the
      //   admin's markets); access-logged as member.messages_viewed (page
      //   numbers only); not MCP-allowlisted. Read only: the member's rows of
      //   the member delivery ledger, no address, words or full provider id.
      // 2026-11-07 (#5723 slice 2.3): AdminEmailCountsController (+1
      //   controller) with GET /admin/emails/counts (+1 path, +1 total, +1
      //   role_gated). `viewer` + `notification:view`, like the catalog;
      //   head office only in the handler (403 EMAIL_COUNTS_COUNTRY_SCOPED),
      //   since the counts cover every country; 10 a minute per admin. Counts
      //   only, no member data, so no access-log row. Not MCP-allowlisted.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-07
      //   (#5796 slice 2): AdminLookupController, described above.
      // +1 total / +1 role_gated 2026-11-08 (#5862 P-L4): POST
      //   /admin/universal-search, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-10
      //   (#5708 S18 slice 2): GET /admin/withdrawals/{id}, described above.
      // +1 controller / +1 path / +1 total / +1 role_gated 2026-11-10
      //   (#5708 S18 slice 3): MemberSummaryController with
      //   GET /admin/members/{id}/summary. `viewer`, country scoped (a
      //   missing market counts as Thailand; a member outside the admin's
      //   markets is 404, the same as missing; an admin with no countries
      //   is 403 before the read; no head-office fallback), MCP-readable
      //   (@AdminMcpRead, the WebMCP tool get_member_summary), the WebMCP
      //   agent budget and 60 a minute, access-logged as
      //   member.summary_viewed. Read only: member id, market, Bangkok join
      //   day, status, membership, counts and money cut to 2 decimals, and
      //   flags. No name, email, phone, national id, address, bank, account,
      //   wallet or token.
      // +1 controller / +3 paths / +4 total / +4 role_gated 2026-11-11
      //   (#5710 E7): AdminProblemReportsController. POST
      //   /admin/problem-reports (`viewer`, any signed-in admin; 5 an hour
      //   per admin, 50 a day for everyone; not scoped, not MCP, no member
      //   data, writes one activity row without the report), GET
      //   /admin/problem-reports/availability (`viewer`, `{ available }`,
      //   never the address), and GET and PUT /admin/problem-reports/email
      //   (`superadmin`; the write is head office only, 403
      //   GLOBAL_SETTING_COUNTRY_SCOPED, one activity row with the address
      //   masked). The two email routes share one path.
      // -2 controllers / -11 paths / -14 total / -13 authenticated / -1
      //   public 2026-11-22 (#6834 step 2): the GoGoSpend routes removed
      //   with their module. SpendController's 13 member routes (Firebase +
      //   terms + rate limit) and SpendBankLinkCallbackController's public
      //   POST /spend/bank-link/callbacks (the Salt Edge callback) are gone;
      //   each path now gets the router's 404. GET /product-access/me and the
      //   admin product-access routes are unchanged.
      // +1 controller / +2 paths / +2 total / +2 role_gated 2026-11-28
      //   (#4970 S2, BE-13): AdminPointGrantController with
      //   POST /point/admin-point-grants and
      //   POST /point/admin-point-grants/{id}/approve. `superadmin` on the
      //   handler, behind AdminPointGrantScheduleGuard (head office, then 503
      //   POINT_GRANT_SCHEDULE_DISABLED while ADMIN_POINT_GRANT_SCHEDULE_ENABLED
      //   is not `1`). Not MCP-allowlisted. Stubs: 501 while on, nothing is
      //   stored or given until a later slice.
      // +1 path / +1 total / +1 internal 2026-12-09:
      //   POST /admin/session/access/exchange on AdminSessionController
      //   (AdminForwarderGuard + RateLimitGuard). Exchanges a verified human
      //   Cloudflare Access JWT for a whitelisted web admin session.
      // +1 controller / +5 paths / +5 total / +2 internal / +3 role_gated 2026-12-09:
      //   AdminAccessRequestsController with POST /admin/access-requests/mine
      //   and POST /admin/access-requests/submit (`internal`, AdminForwarderGuard
      //   + RateLimitGuard), plus GET /admin/access-requests,
      //   POST /admin/access-requests/{id}/approve, and
      //   POST /admin/access-requests/{id}/reject (`role-gated`, AuthAdminGuard
      //   + RolesGuard(`superadmin`) + RateLimitGuard + HQ-only check).
      total: 730,
      controllers: 128,
      paths: 635,
      public: 97,
      authenticated: 136,
      role_gated: 481,
      partner_scoped: 1,
      internal: 15,
    });

    const keys = inventory.routes.map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(JSON.stringify(inventory)).not.toMatch(
      /https?:\/\/|Bearer\s|(?:sk|pk)_[A-Za-z0-9]|cookie=|authorization=/i,
    );
    expect(inventory.routes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/telegram-auth/success' }),
        expect.objectContaining({ path: '/telegram-auth/verify' }),
        expect.objectContaining({ path: '/telegram-auth/complete' }),
      ]),
    );
  });

  // #4336 slice A: both merge routes are Super Admin only on the handler. The
  // write sits behind the switch guard too, and is the exact path the #5129
  // 6 MiB parser keys on.
  it('classifies the member merge preview and write as Super Admin routes (#4336)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/member-merges/preview'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'POST', '/admin/member-merges')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'MemberMergeSwitchGuard'],
      roles: ['superadmin'],
    });
  });

  // #4970 S2: both point-grant routes are Super Admin only on the handler and
  // sit behind the schedule switch guard. Give now has no such guard.
  it('classifies the point-grant create and approve as Super Admin routes behind the switch guard (#4970)', () => {
    for (const path of [
      '/point/admin-point-grants',
      '/point/admin-point-grants/{id}/approve',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: [
          'AuthAdminGuard',
          'RolesGuard',
          'AdminPointGrantScheduleGuard',
        ],
        roles: ['superadmin'],
      });
    }
    expect(
      findRoute(inventory, 'POST', '/point/admin-create-point').guards,
    ).not.toContain('AdminPointGrantScheduleGuard');
  });

  // #3133 F2: the saved shop-orders-watch runs are a viewer read, HQ only in
  // the controller (the inventory counts the role, not the scope).
  it('classifies the shop orders watch runs as a viewer read', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/shop-orders-watch/runs'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
  });

  it('classifies POST /admin/session/access/exchange as internal behind forwarder + rate limit', () => {
    expect(
      findRoute(inventory, 'POST', '/admin/session/access/exchange'),
    ).toMatchObject({
      classification: 'internal',
      guards: ['AdminForwarderGuard', 'RateLimitGuard'],
    });
  });

  it('classifies all five /admin/access-requests routes accurately', () => {
    for (const path of [
      '/admin/access-requests/mine',
      '/admin/access-requests/submit',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'internal',
        guards: ['AdminForwarderGuard', 'RateLimitGuard'],
      });
    }
    expect(findRoute(inventory, 'GET', '/admin/access-requests')).toMatchObject(
      {
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
        roles: ['superadmin'],
      },
    );
    for (const path of [
      '/admin/access-requests/{id}/approve',
      '/admin/access-requests/{id}/reject',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
        roles: ['superadmin'],
      });
    }
  });

  // #4178: the Given by list of the Rewards history is a viewer read, geo
  // scoped in the service like GET /admin/rewards.
  it('classifies the rewards Given by list as a viewer read (#4178)', () => {
    expect(findRoute(inventory, 'GET', '/admin/rewards/givers')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #3504 S1: the reward list is a Super Admin money route with the class
  // guards only; its switch, the idempotency index and head office are
  // checked in the service.
  it('classifies the reward list give as a Super Admin route (#3504)', () => {
    expect(findRoute(inventory, 'POST', '/admin/rewards/give')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #3504 S2b: cancelling a later payout is the give's twin: a Super Admin
  // money route with the class guards only, on the same controller; head
  // office, the id, the reason and the state are checked in the service.
  it('classifies the cancel of a later payout exactly like the give (#3504)', () => {
    expect(
      findRoute(inventory, 'POST', '/admin/rewards/scheduled/{id}/cancel'),
    ).toEqual({
      ...findRoute(inventory, 'POST', '/admin/rewards/give'),
      path: '/admin/rewards/scheduled/{id}/cancel',
      handler: 'cancel',
    });
    expect(
      findRoute(inventory, 'POST', '/admin/rewards/scheduled/{id}/cancel'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'RewardGiveController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #5484: releasing a refused reward key is the give's twin: a Super Admin
  // money route with the class guards only, on the same controller; head
  // office, the key, the reason, the asker and the proof are checked in the
  // service.
  it('classifies the reward key release exactly like the give (#5484)', () => {
    expect(findRoute(inventory, 'POST', '/admin/rewards/key-release')).toEqual({
      ...findRoute(inventory, 'POST', '/admin/rewards/give'),
      path: '/admin/rewards/key-release',
      handler: 'releaseKey',
    });
  });

  // #4177: the Rewards and compensation totals are a viewer read, country
  // scoped in the service like GET /admin/rewards.
  it('classifies the rewards summary as a viewer read', () => {
    expect(findRoute(inventory, 'GET', '/admin/rewards/summary')).toMatchObject(
      {
        classification: 'role-gated',
        roles: ['viewer'],
      },
    );
  });

  // Security decision 05 (2026-10-25): the four pre-auth admin routes stay
  // reachable without a bearer, but only the admin server may call them, so
  // they classify as internal (an internal secret), not public.
  it('classifies the four pre-auth admin routes as internal', () => {
    for (const [method, path] of [
      ['POST', '/admin/login'],
      ['POST', '/admin/accept-invite'],
      ['POST', '/admin/forgot-password'],
      ['POST', '/admin/reset-password'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'internal',
        guards: [
          'AuthAdminGuard',
          'RolesGuard',
          'AdminForwarderGuard',
          'RateLimitGuard',
        ],
        roles: [],
      });
    }
  });

  it('classifies a public route that carries AdminForwarderGuard as internal', () => {
    expect(
      classifyRouteSecurity({
        guardMetadata: [
          AuthAdminGuard,
          RolesGuard,
          AdminForwarderGuard,
          RateLimitGuard,
        ],
        rolesMetadata: undefined,
        isPublic: true,
      }),
    ).toEqual({
      classification: 'internal',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'AdminForwarderGuard',
        'RateLimitGuard',
      ],
      roles: [],
    });
  });

  // #2889: the eight money-operation routes counted above. The held list is
  // `viewer`; every preview and write sits above it, and the month-wide
  // Involve apply sits at `superadmin`.
  it('classifies the admin money-operation routes', () => {
    const admin = ['AuthAdminGuard', 'RolesGuard'];
    for (const [method, path, role] of [
      ['GET', '/admin/money-operations/held-conversions', 'viewer'],
      // #4955: SEC-9 hold rule metadata (auto_enabled false).
      ['GET', '/admin/money-operations/held-conversion-rules', 'viewer'],
      // #3108 slice 3: the read-only Unclaimed list.
      ['GET', '/admin/money-operations/unclaimed', 'viewer'],
      ['POST', '/admin/money-operations/held-conversions/preview', 'approver'],
      ['POST', '/admin/money-operations/held-conversions/decide', 'approver'],
      ['GET', '/admin/money-operations/mycashback/stranded', 'approver'],
      ['POST', '/admin/money-operations/mycashback/preview', 'approver'],
      ['POST', '/admin/money-operations/mycashback/adjudicate', 'approver'],
      ['POST', '/admin/money-operations/involve-refresh/preview', 'approver'],
      ['POST', '/admin/money-operations/involve-refresh/apply', 'superadmin'],
      // #4955: multi-partner refresh (apply kill-switched).
      ['POST', '/admin/money-operations/partner-refresh/preview', 'approver'],
      ['POST', '/admin/money-operations/partner-refresh/apply', 'superadmin'],
      // #3103: changes who a held untagged Involve order is credited to.
      ['POST', '/admin/money-operations/claim-attach/preview', 'approver'],
      ['POST', '/admin/money-operations/claim-attach', 'approver'],
      // #5211: page 22's IDs box, up to 20 Involve IDs with a reason.
      [
        'POST',
        '/admin/money-operations/involve-reread-ids/preview',
        'approver',
      ],
      ['POST', '/admin/money-operations/involve-reread-ids/apply', 'approver'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: admin,
        roles: [role],
      });
    }
  });

  // #3131: the unsorted rejection-note list is `viewer`; saving a type for a
  // note is `approver`.
  it('classifies the admin rejection-reason routes', () => {
    for (const [method, path, role] of [
      ['GET', '/admin/rejection-reasons/unmapped', 'viewer'],
      ['GET', '/admin/rejection-reasons/mapped', 'viewer'],
      ['POST', '/admin/rejection-reasons/map', 'approver'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: [role],
      });
    }
  });

  // #3130 / #4955: weekly counts + alert settings.
  it('classifies the untagged-orders routes', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/untagged-orders/weekly'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/untagged-orders/settings'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/admin/untagged-orders/settings'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['approver'],
    });
  });

  // #3130 slice D: programme rules. Reads are `viewer` (brands:view);
  // recording an operator's rules record is `superadmin`.
  it('classifies the programme-rules routes', () => {
    for (const [method, path, role] of [
      ['GET', '/admin/programme-rules/report', 'viewer'],
      ['GET', '/admin/programme-rules/offer/{offerId}', 'viewer'],
      ['POST', '/admin/programme-rules/offer/{offerId}', 'superadmin'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: [role],
      });
    }
  });

  // #3112 accept this list: every admin can read the short-list guard's
  // state; previewing and accepting a refused list is `superadmin` only.
  it('classifies the partner-list routes', () => {
    for (const [method, path, role] of [
      ['GET', '/admin/partner-lists', 'viewer'],
      ['POST', '/admin/partner-lists/{source}/accept/preview', 'superadmin'],
      ['POST', '/admin/partner-lists/{source}/accept', 'superadmin'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: [role],
      });
    }
  });

  // #3132: one admin search box (member, partner record, claim, tap, payout)
  // to a linked chain. Read only; rate limited like the member list.
  it('classifies the admin universal-search route', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/universal-search'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #5862 P-L4: the same search as a POST, the text in the body. The GET's
  // guards and tier.
  it('classifies the admin universal-search POST (#5862)', () => {
    expect(
      findRoute(inventory, 'POST', '/admin/universal-search'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'UniversalSearchController',
      handler: 'searchByBody',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #3477: one member's activity timeline. Read only, the `viewer` floor of
  // the other member reads.
  it('classifies the admin member activity route', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/members/{userId}/activity'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4069: one member's GoGoPass billing history. Read only, the `viewer`
  // floor of the activity read on the same page.
  it('classifies the admin member billing route (#4069)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/members/{userId}/billing'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4209: the GoGoPass admin reads. `viewer`, like the member billing read;
  // no rate limit, so only the two admin guards.
  it('classifies the GoGoPass admin reads (#4209)', () => {
    for (const path of [
      '/admin/gogopass',
      '/admin/gogopass/members',
      '/admin/gogopass/members/{userId}',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['viewer'],
      });
    }
  });

  // #4363: the member lookup. `viewer` on the guard; the handler then admits
  // support and up and the built-in Accountant. Rate limited per admin.
  it('classifies the admin member lookup route (#4363)', () => {
    expect(findRoute(inventory, 'GET', '/admin/members/lookup')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #5796 slice 2: the command palette's member and record lookup. A POST
  // read at `viewer`, rate limited per admin like the universal search.
  it('classifies the admin palette lookup route (#5796)', () => {
    expect(findRoute(inventory, 'POST', '/admin/lookup')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #5862 P-L1: the catalog picture upload. `approver` + catalog:manage,
  // rate limited at 10 a minute; head office and region leads only (the
  // banner writes' worldwide check) and PNG, JPEG or WebP bytes only.
  it('classifies the admin catalog picture upload (#5862)', () => {
    expect(
      findRoute(inventory, 'POST', '/admin/catalog/media/uploads'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['approver'],
    });
  });

  // #3960: the Platform activity CSV export. `support` and up (a bulk export,
  // like the transactions export), not MCP-allowlisted, rate limited.
  it('classifies the Platform activity export (#3960)', () => {
    expect(findRoute(inventory, 'GET', '/admin/activity/export')).toMatchObject(
      {
        classification: 'role-gated',
        guards: expect.arrayContaining([
          'AuthAdminGuard',
          'RolesGuard',
          'RateLimitGuard',
        ]),
        roles: ['support'],
      },
    );
  });

  // #4364 (BE-23): the conversion list CSV export. `support` and up, like the
  // Platform activity export, not MCP-allowlisted, rate limited.
  it('classifies the conversion list export (#4364)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/conversion-all/export'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['support'],
    });
  });

  // #2835: the Xtra import preview and apply both write-gate at `superadmin`,
  // the bar every shop-link write keeps.
  it('classifies the shop-link Xtra import routes', () => {
    for (const path of [
      '/admin/shop-links/xtra-import/preview',
      '/admin/shop-links/xtra-import',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['superadmin'],
      });
    }
  });

  // v2 Home engagement: the thirteen routes counted above, with the guards and
  // roles they must keep. The public reads carry only the rate limiter; the
  // member routes resolve the subject from the token; the admin writes sit
  // above `viewer`.
  it('classifies the Daily Rewards, More feed, Flash Sale and floating widget routes', () => {
    const member = [
      'DailyCheckinEnabledGuard',
      'FirebaseAuthGuard',
      'TermsAcceptanceGuard',
      'RateLimitGuard',
    ];
    for (const [method, path] of [
      ['GET', '/rewards/daily-checkin'],
      ['POST', '/rewards/daily-checkin/claim'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'authenticated',
        guards: member,
        roles: [],
      });
    }
    expect(
      findRoute(inventory, 'GET', '/rewards/daily-checkin/schedule'),
    ).toMatchObject({
      classification: 'public',
      guards: ['DailyCheckinEnabledGuard', 'RateLimitGuard'],
      roles: [],
    });
    for (const path of [
      '/offer/home-feed',
      '/flash-sale/current',
      '/floating-widget',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject({
        classification: 'public',
        guards: ['RateLimitGuard'],
        roles: [],
      });
    }
    const admin = ['AuthAdminGuard', 'RolesGuard'];
    for (const [method, path, role] of [
      ['GET', '/admin/flash-sales', 'viewer'],
      ['POST', '/admin/flash-sales', 'support'],
      ['PUT', '/admin/flash-sales/{id}', 'support'],
      ['DELETE', '/admin/flash-sales/{id}', 'support'],
      ['GET', '/admin/floating-widget/{market}', 'viewer'],
      ['PUT', '/admin/floating-widget/{market}', 'support'],
      ['POST', '/admin/floating-widget/media', 'support'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: admin,
        roles: [role],
      });
    }
    // The feed must not be swallowed by OfferController's `GET /offer/{id}`:
    // both exist, and the literal path is its own route.
    expect(findRoute(inventory, 'GET', '/offer/{id}')).toBeDefined();
  });

  // In-app "GoGoCash updates" and campaign approve/retract, counted above,
  // with the guards and roles they must keep.
  it('classifies the in-app updates and campaign approve/retract routes', () => {
    const member = [
      'FirebaseAuthGuard',
      'TermsAcceptanceGuard',
      'RateLimitGuard',
    ];
    for (const [method, path] of [
      ['GET', '/notifications/updates'],
      ['GET', '/notifications/updates/summary'],
      ['GET', '/notifications/updates/{campaignId}'],
      ['POST', '/notifications/updates/read'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'authenticated',
        guards: member,
        roles: [],
      });
    }
    expect(
      findRoute(
        inventory,
        'POST',
        '/admin/notification-campaigns/{id}/approve',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['approver'],
    });
    expect(
      findRoute(
        inventory,
        'POST',
        '/admin/notification-campaigns/{id}/retract',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['support'],
    });
    // #4232 BE-18: Send back has the same access as Approve.
    expect(
      findRoute(
        inventory,
        'POST',
        '/admin/notification-campaigns/{id}/send-back',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['approver'],
    });
  });

  // In-app support chat member routes and the admin close/read/mute routes,
  // counted above.
  it('classifies the in-app support chat member and admin close/read/mute routes', () => {
    for (const [method, path] of [
      ['GET', '/support/chat'],
      ['GET', '/support/chat/messages'],
      ['POST', '/support/chat/messages'],
      ['POST', '/support/chat/read'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'authenticated',
        guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
        roles: [],
      });
    }
    for (const path of [
      '/admin/customer-inbox/{threadId}/close',
      '/admin/customer-inbox/{threadId}/read',
      '/admin/customer-inbox/{threadId}/mute',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['support'],
      });
    }
  });

  // #4273 (BE-08 slice 1): the v2 inbox's chat-state writes, counted above,
  // carry the reply route's guards and role.
  it('classifies the inbox chat-state writes exactly like send (#4273)', () => {
    const send = findRoute(
      inventory,
      'POST',
      '/admin/customer-inbox/{threadId}/send',
    );
    for (const [method, path, handler] of [
      ['POST', '/admin/customer-inbox/{threadId}/unread', 'markUnread'],
      ['POST', '/admin/customer-inbox/{threadId}/following', 'setFollowing'],
      ['POST', '/admin/customer-inbox/{threadId}/alerts', 'setAlerts'],
      ['POST', '/admin/customer-inbox/{threadId}/block', 'block'],
      ['DELETE', '/admin/customer-inbox/{threadId}/block', 'unblock'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toEqual({
        ...send,
        method,
        path,
        handler,
      });
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['support'],
      });
    }
  });

  // #4273 (BE-08 slice 2): notes for admins and saved replies, counted
  // above, carry the chat list's role and permission for reads and send's
  // for writes. The list's rate limit stays on the list and the counts.
  it('classifies the inbox notes and saved replies like the chat list and send (#4273)', () => {
    const list = findRoute(inventory, 'GET', '/admin/customer-inbox');
    const send = findRoute(
      inventory,
      'POST',
      '/admin/customer-inbox/{threadId}/send',
    );
    for (const [method, path, handler, like] of [
      [
        'GET',
        '/admin/customer-inbox/members/{userId}/notes',
        'listNotes',
        list,
      ],
      ['POST', '/admin/customer-inbox/members/{userId}/notes', 'addNote', send],
      [
        'DELETE',
        '/admin/customer-inbox/members/{userId}/notes/{noteId}',
        'deleteNote',
        send,
      ],
      ['GET', '/admin/customer-inbox/saved-replies', 'listSavedReplies', list],
      ['POST', '/admin/customer-inbox/saved-replies', 'addSavedReply', send],
      [
        'PUT',
        '/admin/customer-inbox/saved-replies/{id}',
        'updateSavedReply',
        send,
      ],
      [
        'DELETE',
        '/admin/customer-inbox/saved-replies/{id}',
        'deleteSavedReply',
        send,
      ],
    ] as const) {
      expect(findRoute(inventory, method, path)).toEqual({
        ...like,
        method,
        path,
        controller: 'AdminSupportInboxNotesController',
        handler,
        // The list and its counts carry RateLimitGuard. Notes and saved
        // replies keep the role guards only.
        guards: like === list ? ['AuthAdminGuard', 'RolesGuard'] : like.guards,
      });
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: [like === list ? 'viewer' : 'support'],
      });
    }
  });

  // #5723 slice 2.3: the email counts carry the catalog's class guards on a
  // controller of their own, with the catalog's viewer floor, plus the
  // handler's rate limit.
  it('classifies the email counts read like the email catalog, plus a rate limit (#5723)', () => {
    const catalog = findRoute(inventory, 'GET', '/admin/emails/catalog');
    expect(catalog).toMatchObject({
      guards: ['AuthAdminGuard', 'RolesGuard'],
    });
    expect(findRoute(inventory, 'GET', '/admin/emails/counts')).toEqual({
      ...catalog,
      path: '/admin/emails/counts',
      controller: 'AdminEmailCountsController',
      handler: 'counts',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
    });
    expect(findRoute(inventory, 'GET', '/admin/emails/counts')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
  });

  it('classifies the Send to Super Admin routes by who may reach each (#5710 E7)', () => {
    expect(
      findRoute(inventory, 'POST', '/admin/problem-reports'),
    ).toMatchObject({
      controller: 'AdminProblemReportsController',
      classification: 'role-gated',
      roles: ['viewer'],
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/problem-reports/availability'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
      guards: ['AuthAdminGuard', 'RolesGuard'],
    });
    for (const method of ['GET', 'PUT']) {
      expect(
        findRoute(inventory, method, '/admin/problem-reports/email'),
      ).toMatchObject({
        classification: 'role-gated',
        roles: ['superadmin'],
        guards: ['AuthAdminGuard', 'RolesGuard'],
      });
    }
  });

  it('classifies AdminEmails GET members/catalog/ops-routing as role-gated', () => {
    for (const path of [
      '/admin/emails/members',
      '/admin/emails/catalog',
      '/admin/emails/ops-routing',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject({
        classification: 'role-gated',
      });
    }
  });

  // #5723 (email slice 2.2): the preview reads like the catalog, with a rate
  // limit after the class guards.
  it('classifies the email preview as a rate-limited viewer read (#5723)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/emails/templates/{key}/preview'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminEmailsController',
      handler: 'preview',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  it('classifies admin role mutations as role-gated superadmin (#4262)', () => {
    expect(findRoute(inventory, 'GET', '/admin/roles')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'POST', '/admin/roles')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'PUT', '/admin/roles/{id}')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'DELETE', '/admin/roles/{id}')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
  });

  // #2464 / #2465 / #2467: Sponsor MVP-E board + MVP-S OpenQuok webhook.
  it('classifies POST /withdraw/distribute-quest-rank as role-gated', () => {
    expect(
      findRoute(inventory, 'POST', '/withdraw/distribute-quest-rank'),
    ).toMatchObject({ classification: 'role-gated' });
  });

  it('classifies POST /withdraw/delete-user-data as role-gated (#4066)', () => {
    expect(
      findRoute(inventory, 'POST', '/withdraw/delete-user-data'),
    ).toMatchObject({ classification: 'role-gated' });
  });

  // #3113 slice 2: the app's "withdraw first" read is guarded like the member
  // balance read POST /withdraw/check.
  it('classifies GET /withdraw/account-closure-payout as authenticated, guarded like POST /withdraw/check (#3113)', () => {
    const expected = {
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard'],
      roles: [],
    };
    expect(
      findRoute(inventory, 'GET', '/withdraw/account-closure-payout'),
    ).toMatchObject(expected);
    expect(findRoute(inventory, 'POST', '/withdraw/check')).toMatchObject(
      expected,
    );
  });

  it('classifies Sponsor Partner Connect + Quest-board routes (#2464/#2465/#2467)', () => {
    expect(findRoute(inventory, 'POST', '/v1/partner/events')).toMatchObject({
      classification: 'public',
    });
    expect(
      inventory.routes.filter((route) => route.path === '/partner/events'),
    ).toEqual([]);

    expect(findRoute(inventory, 'GET', '/go/{code}')).toMatchObject({
      classification: 'public',
    });
    expect(
      findRoute(inventory, 'GET', '/admin/sponsors/accounts'),
    ).toMatchObject({ classification: 'role-gated' });

    expect(
      findRoute(
        inventory,
        'GET',
        '/admin/sponsors/campaigns/{id}/month-close.csv',
      ),
    ).toMatchObject({ classification: 'role-gated' });
    expect(
      findRoute(
        inventory,
        'GET',
        '/admin/sponsors/campaigns/{id}/month-close-internal.csv',
      ),
    ).toMatchObject({ classification: 'role-gated' });
    expect(
      findRoute(inventory, 'POST', '/admin/sponsors/invoices/cpa'),
    ).toMatchObject({ classification: 'role-gated' });
    expect(
      findRoute(
        inventory,
        'POST',
        '/admin/sponsors/invoices/{id}/submit-signoff',
      ),
    ).toMatchObject({ classification: 'role-gated' });
    expect(
      findRoute(inventory, 'POST', '/admin/sponsors/invoices/{id}/signoff'),
    ).toMatchObject({ classification: 'role-gated' });

    expect(findRoute(inventory, 'GET', '/sponsor/missions/live')).toMatchObject(
      {
        classification: 'public',
      },
    );
  });

  // #1248: the generic withdrawal mutations returned a fixed success envelope
  // and a template string while authoritative Mongo state never changed, so the
  // API could claim a money mutation completed when nothing was written. The
  // `counts` equality above already fails if either comes back, but it fails as
  // an opaque `372 !== 371` that names no route. Name them, so a reintroduction
  // says what was reintroduced.
  it('never re-advertises the fake-success generic withdrawal mutations (#1248)', () => {
    const withdrawIdRoutes = inventory.routes.filter(
      (route) =>
        route.path === '/withdraw/{id}' &&
        (route.method === 'PATCH' || route.method === 'DELETE'),
    );

    expect(withdrawIdRoutes).toEqual([]);

    // Positive control: the sibling money routes the issue explicitly protects
    // must still exist, so this test cannot pass by the inventory being empty
    // or the path shape having silently changed.
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/approve'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/mark-paid'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/methods/{id}'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'DELETE', '/withdraw/methods/{id}'),
    ).toBeDefined();
  });

  // #2216: POST /auth/send-otp emailed a login code to any address and
  // POST /auth/verify-otp minted a session from UserOtp. They had no in-repo
  // caller. #2212 locked them behind LEGACY_EMAIL_OTP_ENABLED; #2216 deleted
  // the routes, the collection, and the switch. The `counts` equality above
  // already fails if either comes back, but it fails as `75 !== 77`. Name
  // them, so a reintroduction says what was reintroduced.
  it('never re-advertises the retired UserOtp send/verify routes (#2216)', () => {
    const retired = inventory.routes.filter(
      (route) =>
        route.path === '/auth/send-otp' || route.path === '/auth/verify-otp',
    );

    expect(retired).toEqual([]);

    expect(
      findRoute(inventory, 'POST', '/auth/email/request-otp'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'POST', '/auth/email/verify-otp'),
    ).toBeDefined();
  });

  // The native admin app (apps/admin-native) was retired on 2026-10-16, and
  // its three body-token session routes went with it. The `counts` equality
  // above already fails if any comes back; name them so a reintroduction says
  // what was reintroduced. The web cookie routes must stay.
  it('never re-advertises the retired native admin session routes', () => {
    const retired = inventory.routes.filter((route) =>
      route.path.startsWith('/admin/session/native/'),
    );

    expect(retired).toEqual([]);

    expect(
      findRoute(inventory, 'POST', '/admin/session/refresh'),
    ).toBeDefined();
    expect(findRoute(inventory, 'POST', '/admin/session/logout')).toBeDefined();
    expect(
      findRoute(inventory, 'POST', '/admin/session/bff/logout'),
    ).toBeDefined();
  });

  it('classifies representative public, member, role, partner, and internal routes', () => {
    expect(findRoute(inventory, 'GET', '/robots.txt')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    // Decision 05 (2026-10-25): /admin/login sits behind AdminForwarderGuard.
    expect(findRoute(inventory, 'POST', '/admin/login')).toMatchObject({
      classification: 'internal',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'AdminForwarderGuard',
        'RateLimitGuard',
      ],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/admin/regions')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/session/bff/logout'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['RateLimitGuard', 'AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'POST', '/auth/mobile/init')).toMatchObject({
      classification: 'public',
      guards: ['RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/compare/rank')).toMatchObject({
      classification: 'public',
      guards: ['OptionalFirebaseAuthGuard', 'RateLimitGuard'],
      roles: [],
    });
    // #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve
    // requires sign-in, enforced only while GOLINK_PREVIEW_REQUIRE_SIGNIN=1.
    // GoLinkPreviewSignInGuard is a flag-conditional member gate, counted like
    // optional auth: `public` until the flag is on, because a guest reaches
    // the route by default. If the gate is ever replaced by FirebaseAuthGuard
    // itself (after the flag has been on and the old builds are gone), this
    // moves to `authenticated` and the counts above move with it.
    expect(findRoute(inventory, 'POST', '/golink/preview')).toMatchObject({
      classification: 'public',
      guards: ['GoLinkPreviewSignInGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/product-access/me')).toMatchObject({
      classification: 'public',
      guards: ['OptionalFirebaseAuthGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/admin/product-access')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/admin/product-access/{product}'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'POST', '/gototrack/detect')).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/user/mycashback/claim/email/request'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: [
        'FirebaseAuthGuard',
        'TermsAcceptanceGuard',
        'MyCashbackLinkingClosedGuard',
      ],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/mycashback-claim/request'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/mycashback-claim/verify'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/approve'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/payout-details'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: [
        'FirebaseAuthGuard',
        'TermsAcceptanceGuard',
        'RateLimitGuard',
        'PlayIntegrityGuard',
      ],
      roles: [],
    });
    // Play Integrity v1: supplemental, last, on every customer money route.
    for (const [method, path] of [
      ['POST', '/withdraw'],
      ['POST', '/withdraw/signature'],
      ['POST', '/withdraw/request-manual'],
      ['POST', '/withdraw/bank-transfer'],
      ['POST', '/withdraw/methods'],
      ['PATCH', '/withdraw/methods/{id}'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'authenticated',
        guards: [
          'FirebaseAuthGuard',
          'TermsAcceptanceGuard',
          'PlayIntegrityGuard',
        ],
        roles: [],
      });
    }
    expect(
      findRoute(inventory, 'POST', '/play-integrity/challenge'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/auth/link/email-password'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    // #3665 / #3670 / #4417: proving the current phone, proving it is you
    // before a first phone or any other sign-in method, and the phone link
    // that spends either proof.
    for (const path of [
      '/auth/reauth/phone',
      '/auth/reauth/add-phone',
      '/auth/reauth/add-sign-in',
      '/auth/reauth/minipay-nonce',
      '/auth/firebase',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'authenticated',
        guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
        roles: [],
      });
    }
    // #3664: proving it is you for an email change, and the change itself.
    for (const path of [
      '/auth/reauth/email',
      '/auth/reauth/password',
      '/auth/email/change',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'authenticated',
        guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
        roles: [],
      });
    }
    expect(
      findRoute(
        inventory,
        'POST',
        '/brand/{id}/integrations/{integrationId}/sync',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'PUT', '/brand/{id}/routes')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(
      findRoute(inventory, 'POST', '/brand/bulk-attach-tracking/preview'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(
      findRoute(inventory, 'POST', '/brand/bulk-attach-tracking/commit'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    // #3981: switching a brand off and on has the delete's bar.
    expect(findRoute(inventory, 'PATCH', '/brand/{id}/switch')).toMatchObject({
      classification: 'role-gated',
      roles: findRoute(inventory, 'DELETE', '/brand/{id}').roles,
    });
    expect(findRoute(inventory, 'DELETE', '/brand/{id}').roles).toEqual([
      'support',
    ]);
    expect(findRoute(inventory, 'POST', '/admin/find-campaign')).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    // #5486 slice B: the brand match has Find's bar.
    expect(findRoute(inventory, 'POST', '/admin/brand-match')).toMatchObject({
      classification: 'role-gated',
      roles: findRoute(inventory, 'POST', '/admin/find-campaign').roles,
    });
    // #5486 slice C: the join and its Undo have brand grouping's bar.
    for (const path of ['/admin/brand-join', '/admin/brand-join/{id}/undo']) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['superadmin'],
      });
      expect(findRoute(inventory, 'POST', path).roles).toEqual(
        findRoute(inventory, 'POST', '/admin/brand-grouping').roles,
      );
    }
    // #4216: category order and search clash-check take brands:manage writes.
    expect(findRoute(inventory, 'PUT', '/admin/category-order')).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/search/rules/clash-check'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    // #3971: Brands list summary has the list's viewer bar and market check.
    expect(
      findRoute(inventory, 'GET', '/admin/brand-pages/summary'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'GET', '/admin/brand-pages').roles).toEqual([
      'viewer',
    ]);
    // #4365: the brand country list save has the brand save's bar; the
    // picker and the shop slug check are reads like their neighbours.
    expect(findRoute(inventory, 'PUT', '/brand/{id}/countries')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: findRoute(inventory, 'PATCH', '/brand/{id}').roles,
    });
    expect(findRoute(inventory, 'PATCH', '/brand/{id}').roles).toEqual([
      'support',
    ]);
    expect(findRoute(inventory, 'GET', '/brand/shop-slug-check')).toMatchObject(
      {
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['viewer'],
      },
    );
    expect(
      findRoute(inventory, 'GET', '/admin/countries-with-regions'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    // #4537: the program order save has the main-link save's roles.
    expect(
      findRoute(
        inventory,
        'PUT',
        '/admin/brand-pages/{brandId}/{country}/order',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
    expect(
      findRoute(
        inventory,
        'PUT',
        '/admin/brand-pages/{brandId}/{country}/main-link',
      ).roles,
    ).toEqual(['superadmin']);
    expect(
      findRoute(
        inventory,
        'POST',
        '/brand/{id}/product-imports/{importId}/review',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(findRoute(inventory, 'POST', '/partner/v1/events')).toMatchObject({
      classification: 'partner-scoped',
      guards: ['PartnerCredentialGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/involve/create-affiliate-ai/{email}'),
    ).toMatchObject({
      classification: 'internal',
      guards: ['ApiKeyGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/auth/sign-in')).toMatchObject({
      classification: 'authenticated',
      guards: ['CrossmintAuthGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'GET', '/customer-billing/gogopass'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/customer-billing/gogopass/sync'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/customer-billing/gogopass/permit'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/customer-billing/gogopass/permit/release'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/app-chrome')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/admin/app-chrome')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'PATCH', '/admin/app-chrome')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'GET', '/home-layout')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/admin/home-layout')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'PUT', '/admin/home-layout')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'GET', '/admin/countries')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'POST', '/admin/countries')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/admin/offer/{id}/country-membership'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    // #5438 slice 3: the one-step accept of a held partner currency.
    expect(
      findRoute(inventory, 'PATCH', '/admin/offer/{id}/partner-currency'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'GET', '/countries')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/shop-links')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/customer-billing/gogopass/permit/start'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/ads/rewarded/permit')).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/ads/rewarded/status')).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/ads/rewarded/ssv')).toMatchObject({
      classification: 'public',
      guards: ['RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/ads/rewarded/ssv')).toMatchObject({
      classification: 'public',
      guards: ['RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/withdraw/coupons/lookup'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/customer-billing/webhooks/revenuecat'),
    ).toMatchObject({
      classification: 'public',
      guards: [],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/webhooks/line-messaging'),
    ).toMatchObject({
      classification: 'public',
      guards: [],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/webhooks/facebook-messenger'),
    ).toMatchObject({
      classification: 'public',
      guards: [],
      roles: [],
    });
    expect(
      findRoute(inventory, 'GET', '/webhooks/facebook-messenger'),
    ).toMatchObject({
      classification: 'public',
      guards: [],
      roles: [],
    });
    // #5724 slice 3.1: signature-checked in the service, switch first.
    // #5862 W-4: a per-client budget runs before it.
    expect(findRoute(inventory, 'POST', '/webhooks/resend')).toMatchObject({
      classification: 'public',
      guards: ['RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'GET', '/admin/customer-inbox')).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/customer-inbox/{threadId}'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/customer-inbox/{threadId}/send'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/customer-inbox/{threadId}/link'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/affiliate/catalog-coverage'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/affiliate/sync-offers'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    for (const method of ['GET', 'POST'] as const) {
      expect(findRoute(inventory, method, '/impact/postback')).toMatchObject({
        classification: 'internal',
        guards: ['ImpactPostbackTokenGuard', 'RateLimitGuard'],
        roles: [],
      });
    }
    expect(
      findRoute(inventory, 'GET', '/admin/tracking-test-orders'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/tracking-test-orders'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['support'],
    });
    expect(
      findRoute(inventory, 'PATCH', '/admin/tracking-test-orders/{id}/result'),
    ).toMatchObject({ classification: 'role-gated', roles: ['support'] });
  });

  it('fails closed on unknown or conflicting guard constructors', () => {
    const SpoofedFirebaseAuthGuard = class FirebaseAuthGuard {};

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [SpoofedFirebaseAuthGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN_GUARD',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [FirebaseAuthGuard, PartnerCredentialGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'CONFLICTING_GUARDS',
      }),
    );
  });

  /**
   * The inverse of the two contracts below, and the one that was missing.
   *
   * `RolesGuard` fails OPEN — roles.guard.ts:33 returns true when no `@Roles()`
   * metadata is present. So `AuthAdminGuard` on its own authenticates but does
   * not authorize: every admin reaches the route, `viewer` included. The two
   * existing assertions catch a declared role with the wrong guards; nothing
   * caught an admin guard with no declared role at all, which classified as a
   * benign 'authenticated' and read as safe in the inventory.
   *
   * This matters most once the admin panel becomes a static SPA and the
   * client-side gate is editable by anyone holding the bundle — the API is then
   * the only thing that refuses.
   */
  it('fails closed on an admin route that authenticates but never authorizes', () => {
    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'UNGATED_ADMIN_ROUTE',
      }),
    );

    // RolesGuard present but no roles declared is the same hole at runtime --
    // the guard short-circuits to true, so pairing it changes nothing on its
    // own. It is reported as BROKEN_ROLE_CONTRACT rather than
    // UNGATED_ADMIN_ROUTE because `normalizeRoles` rejects an explicitly empty
    // array before classification: a bare `@Roles()` is a MALFORMED decorator,
    // which is a different defect from an ABSENT one and was already covered.
    // Both fail closed, which is what matters; asserting the specific code here
    // pins which check owns the case.
    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard, RolesGuard],
        rolesMetadata: [],
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );

    // And the absent-metadata case -- the one this rule exists for -- is
    // UNGATED_ADMIN_ROUTE even when RolesGuard is correctly paired.
    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard, RolesGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'UNGATED_ADMIN_ROUTE',
      }),
    );

    // The correct shape still classifies, so the new rule cannot over-trigger.
    expect(
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard, RolesGuard],
        rolesMetadata: ['approver'],
        isPublic: false,
      }),
    ).toEqual(expect.objectContaining({ classification: 'role-gated' }));
  });

  it('fails closed on broken or contradictory role contracts', () => {
    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard],
        rolesMetadata: ['approver'],
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [RolesGuard],
        rolesMetadata: ['approver'],
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard, RolesGuard],
        rolesMetadata: ['approver'],
        isPublic: true,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );
  });

  it('accepts only a clean API tree without leaking changed paths', () => {
    expect(() => assertCleanApiTree('')).not.toThrow();

    let thrown: unknown;
    try {
      assertCleanApiTree(' M apps/api/src/private-file.ts');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'DIRTY_API_TREE' });
    expect(String((thrown as Error).message)).not.toContain('private-file');
  });

  it('covers every Railway API build input in the clean-tree contract', () => {
    const railway = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../railway.json'), 'utf8'),
    ) as { build?: { watchPatterns?: unknown } };
    const watchPatterns = railway.build?.watchPatterns;
    expect(Array.isArray(watchPatterns)).toBe(true);
    const normalized = (watchPatterns as string[]).map((pattern) =>
      pattern.replace(/^\//, '').replace(/\/\*\*$/, ''),
    );

    for (const watchedPath of normalized) {
      expect({
        watchedPath,
        covered: API_ROUTE_BUILD_INPUT_PATHS.some(
          (inputPath) =>
            watchedPath === inputPath ||
            watchedPath.startsWith(`${inputPath}/`),
        ),
      }).toEqual({ watchedPath, covered: true });
    }
    for (const inputPath of API_ROUTE_BUILD_INPUT_PATHS) {
      expect({
        inputPath,
        watched: normalized.some(
          (watchedPath) =>
            watchedPath === inputPath ||
            watchedPath.startsWith(`${inputPath}/`),
        ),
      }).toEqual({ inputPath, watched: true });
    }
  });

  it('verifies an allowlisted preview, full deployment proof, and exact runtime route set', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const runtimeDocument = openApiDocumentFor(inventory);
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        return jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        });
      }
      return jsonResponse(runtimeDocument);
    });

    const result = await verifyPreviewRouteInventory({
      sourceInventory: inventory,
      previewOrigin: PREVIEW_API_ORIGIN,
      expectedRevision: REVISION,
      fetchImpl,
    });

    expect(result).toEqual({
      environment: 'preview',
      revision: REVISION,
      runtime_route_count: inventory.routes.length,
      route_sets_match: true,
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url.startsWith(`${PREVIEW_API_ORIGIN}/`)).toBe(true);
      expect(call.init).toMatchObject({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      });
      expect(call.init?.headers).toMatchObject({
        accept: 'application/json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      });
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('rejects non-allowlisted preview origins before network access', async () => {
    const fetchImpl = jest.fn();

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: 'https://api.gogocash.co',
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_ORIGIN_NOT_ALLOWED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects short, mismatched, or non-preview deployment proof', async () => {
    const cases = [
      { environment: 'preview', revision: 'abc123' },
      { environment: 'preview', revision: 'b'.repeat(40) },
      { environment: 'production', revision: REVISION },
    ];

    for (const proof of cases) {
      const fetchImpl = jest.fn(async () =>
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          ...proof,
        }),
      );
      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code: 'DEPLOYMENT_PROOF_MISMATCH' });
    }
  });

  it('caps preview responses at 2 MiB and emits only a sanitized failure', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        new Response('', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(MAX_PREVIEW_BODY_BYTES + 1),
            [DEPLOYMENT_REVISION_HEADER]: REVISION,
          },
        }),
      );

    let thrown: unknown;
    try {
      await verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'PREVIEW_RESPONSE_TOO_LARGE' });
    expect(String((thrown as Error).message)).not.toContain(PREVIEW_API_ORIGIN);
  });

  it('caps streamed preview responses when Content-Length is absent', async () => {
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_PREVIEW_BODY_BYTES + 1));
        controller.close();
      },
    });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        new Response(oversizedStream, {
          status: 200,
          headers: {
            'content-type': 'application/json',
            [DEPLOYMENT_REVISION_HEADER]: REVISION,
          },
        }),
      );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_RESPONSE_TOO_LARGE' });
  });

  it('applies the 15-second timeout to a stalled response body', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            schema: 'gogocash.deployment-revision.v1',
            environment: 'preview',
            revision: REVISION,
          }),
        )
        .mockImplementationOnce(
          async (_url: string, init?: RequestInit) =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  init?.signal?.addEventListener(
                    'abort',
                    () =>
                      controller.error(
                        new DOMException('aborted', 'AbortError'),
                      ),
                    { once: true },
                  );
                },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  [DEPLOYMENT_REVISION_HEADER]: REVISION,
                },
              },
            ),
        );
      const pending = verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      });
      const observed = pending.then(
        () => undefined,
        (error: unknown) => error,
      );
      while (fetchImpl.mock.calls.length < 2) {
        await Promise.resolve();
      }
      await jest.advanceTimersByTimeAsync(PREVIEW_REQUEST_TIMEOUT_MS);
      await expect(observed).resolves.toMatchObject({
        code: 'PREVIEW_REQUEST_TIMEOUT',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'non-success status',
      status: 503,
      headers: {
        'content-type': 'application/json',
        [DEPLOYMENT_REVISION_HEADER]: REVISION,
      },
      code: 'PREVIEW_HTTP_FAILURE',
    },
    {
      name: 'mismatched deployment revision',
      status: 200,
      headers: {
        'content-type': 'application/json',
        [DEPLOYMENT_REVISION_HEADER]: 'b'.repeat(40),
      },
      code: 'DEPLOYMENT_PROOF_MISMATCH',
    },
    {
      name: 'invalid media type',
      status: 200,
      headers: {
        'content-type': 'text/plain',
        [DEPLOYMENT_REVISION_HEADER]: REVISION,
      },
      code: 'PREVIEW_INVALID_JSON',
    },
  ])(
    'aborts and cancels a stalled response body after an early $name rejection',
    async ({ status, headers, code }) => {
      let aborted = false;
      let cancelled = false;
      const fetchImpl = jest.fn(async (_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
          },
          { once: true },
        );
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([123]));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status, headers },
        );
      });

      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code });
      await Promise.resolve();

      expect(aborted).toBe(true);
      expect(cancelled).toBe(true);
    },
  );

  it('fails when runtime and source route sets differ', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    delete runtimeDocument.paths['/health'];
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(runtimeDocument));

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'RUNTIME_ROUTE_SET_MISMATCH' });
  });

  it('fails when a runtime operationId differs at an unchanged method and path', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    const healthOperation = runtimeDocument.paths['/health']?.get as Record<
      string,
      unknown
    >;
    healthOperation.operationId = 'WrongController_wrongHandler';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(runtimeDocument));

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'RUNTIME_ROUTE_SET_MISMATCH' });
  });

  it('fails when the OpenAPI response is served by a different deployment revision', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(runtimeDocument, {
          headers: {
            'content-type': 'application/json',
            [DEPLOYMENT_REVISION_HEADER]: 'b'.repeat(40),
          },
        }),
      );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'DEPLOYMENT_PROOF_MISMATCH' });
  });

  it('fails closed on missing or duplicate runtime operation IDs', async () => {
    for (const mutation of ['missing', 'duplicate'] as const) {
      const runtimeDocument = openApiDocumentFor(inventory);
      const healthOperation = runtimeDocument.paths['/health']?.get as Record<
        string,
        unknown
      >;
      if (mutation === 'missing') {
        delete healthOperation.operationId;
      } else {
        const rootOperation = runtimeDocument.paths['/']?.get as Record<
          string,
          unknown
        >;
        healthOperation.operationId = rootOperation.operationId;
      }
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            schema: 'gogocash.deployment-revision.v1',
            environment: 'preview',
            revision: REVISION,
          }),
        )
        .mockResolvedValueOnce(jsonResponse(runtimeDocument));

      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_OPENAPI_DOCUMENT' });
    }
  });

  it('rejects JSON-like media types that are neither JSON nor +json', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(
        {
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        },
        { headers: { 'content-type': 'application/jsonp' } },
      ),
    );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_INVALID_JSON' });
  });

  // Saved shops and saved products: the six routes counted above, each a
  // member route behind the full member guard stack. Their rate budgets and
  // maintenance refusal are pinned by saved.controller.spec.ts.
  it('classifies the share smart-link pages and images as public, rate limited only', () => {
    for (const path of [
      '/share/q/{questId}',
      '/share/s/{offerId}',
      '/share/i/{code}',
      '/share/og/q/{file}',
      '/share/og/s/{file}',
      '/share/og/i.png',
      '/share/og/generic.png',
    ]) {
      const route = findRoute(inventory, 'GET', path);
      expect(route).toMatchObject({
        classification: 'public',
        controller: 'ShareController',
        guards: ['RateLimitGuard'],
        roles: [],
      });
    }
  });

  it('classifies the saved shops and saved products routes', () => {
    for (const [method, path] of [
      ['GET', '/saved/shops'],
      ['PUT', '/saved/shops/{shopId}'],
      ['DELETE', '/saved/shops/{shopId}'],
      ['GET', '/saved/products'],
      ['PUT', '/saved/products/{ref}'],
      ['DELETE', '/saved/products/{ref}'],
    ] as const) {
      const route = findRoute(inventory, method, path);
      expect(route).toMatchObject({ classification: 'authenticated' });
      expect(route?.guards).toEqual(
        expect.arrayContaining([
          'FirebaseAuthGuard',
          'TermsAcceptanceGuard',
          'RateLimitGuard',
        ]),
      );
    }
  });

  // #3480 (BE-25): the score history carries the audit route's guards and
  // role; the service applies the same lookup and market scope. #5862 R-L7:
  // both take the credit score list's rate limit, as does the detail read.
  it('classifies the score history read exactly like the audit read (#3480)', () => {
    const audit = findRoute(
      inventory,
      'GET',
      '/admin/credit-scores/{userId}/audit',
    );
    const history = findRoute(
      inventory,
      'GET',
      '/admin/credit-scores/{userId}/history',
    );
    expect(history).toEqual({
      ...audit,
      path: '/admin/credit-scores/{userId}/history',
      handler: 'getScoreHistory',
    });
    expect(history).toMatchObject({
      classification: 'role-gated',
      controller: 'CreditScoresController',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/credit-scores/{userId}'),
    ).toMatchObject({
      classification: 'role-gated',
      handler: 'getUserDetail',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #3478 (BE-25): the sign-ins read carries the billing read's guards and
  // role; the service applies the same member lookup and country scope.
  it('classifies the member sign-ins read exactly like the billing read (#3478)', () => {
    const billing = findRoute(
      inventory,
      'GET',
      '/admin/members/{userId}/billing',
    );
    const signIns = findRoute(
      inventory,
      'GET',
      '/admin/members/{userId}/sign-ins',
    );
    expect(signIns).toEqual({
      ...billing,
      path: '/admin/members/{userId}/sign-ins',
      handler: 'signIns',
    });
    expect(signIns).toMatchObject({
      classification: 'role-gated',
      controller: 'MemberActivityController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #5723 slice 2.4: the member's Messages tab carries the sign-ins read's
  // class guards on the same controller, with `superadmin` on the handler
  // (#4232 decision 2); the service applies the same member lookup and
  // country scope.
  it('classifies the member messages read as a Super Admin read beside the sign-ins (#5723)', () => {
    const signIns = findRoute(
      inventory,
      'GET',
      '/admin/members/{userId}/sign-ins',
    );
    const messages = findRoute(
      inventory,
      'GET',
      '/admin/members/{userId}/messages',
    );
    expect(messages).toEqual({
      ...signIns,
      path: '/admin/members/{userId}/messages',
      handler: 'messages',
      roles: ['superadmin'],
    });
    expect(messages).toMatchObject({
      classification: 'role-gated',
      controller: 'MemberActivityController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #4361 (BE-02 slice 4): the referral payout frames carry the ledger's
  // guards; the service keeps them Thailand-only, like the ledger.
  it('classifies the referral payouts summary exactly like its ledger (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/referral-payouts');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/referral-payouts/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/referral-payouts/summary',
      handler: 'listPayoutsSummary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'ReferralsController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 1): the count summaries are viewer reads with their
  // list's guards; the services apply the country scope. #4703: the credit
  // score list carries GET /user's rate limit, so its summary does too.
  it('classifies the BE-02 list summaries as viewer reads (#4361)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/credit-scores/summary'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/customer-inbox/summary'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
    expect(findRoute(inventory, 'GET', '/admin/customer-inbox')).toMatchObject({
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
    });
  });

  // #4922: the Markets switch (close new sign-ups, pause withdrawals) stays a
  // Super Admin write behind the admin guards. The country check is in the
  // service (each admin changes only its own countries; head office every
  // one), not a guard, so no route, guard or count moves.
  it('classifies the Markets switch as a Super Admin write, unchanged by its country check (#4922)', () => {
    expect(
      findRoute(inventory, 'PATCH', '/admin/market-availability'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminMarketAvailabilityController',
      handler: 'update',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #5650: the app chrome and home layout writes each name one country, so
  // each is that country's own record (the service takes the admin's scope and
  // `assertInScope` checks the country). Country creation applies to every
  // country, so it is head office only (`requireGlobalSettingWrite` in the
  // handler). Neither check is a guard: the three stay Super Admin writes
  // behind the admin guards, and no route, guard or count moves.
  it('classifies the app chrome, home layout and country writes as Super Admin writes, unchanged by their scope checks (#5650)', () => {
    const superAdminWrite = {
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    };
    expect(findRoute(inventory, 'PATCH', '/admin/app-chrome')).toMatchObject({
      ...superAdminWrite,
      controller: 'AdminAppChromeController',
      handler: 'update',
    });
    expect(findRoute(inventory, 'PUT', '/admin/home-layout')).toMatchObject({
      ...superAdminWrite,
      controller: 'AdminHomeLayoutController',
      handler: 'replace',
    });
    expect(findRoute(inventory, 'POST', '/admin/countries')).toMatchObject({
      ...superAdminWrite,
      controller: 'AdminCountriesController',
      handler: 'create',
    });
  });

  // #5301 and #5326: the three settings that apply to every country stay
  // Super Admin writes behind the admin guards. The head-office-only check is
  // inside each handler (`requireGlobalSettingWrite`), not a guard, so no
  // route, guard or count moves. The reads keep their roles.
  it('classifies the global-setting writes as Super Admin, with their reads unchanged (#5301)', () => {
    const superAdminWrite = {
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    };
    expect(
      findRoute(inventory, 'PUT', '/admin/credit-scores/config'),
    ).toMatchObject({ ...superAdminWrite, handler: 'updateConfig' });
    expect(
      findRoute(inventory, 'PATCH', '/admin/product-access/{product}'),
    ).toMatchObject({ ...superAdminWrite, handler: 'setMode' });
    // #3960 round 2 delta N2: the referral programme save is rate limited.
    expect(
      findRoute(inventory, 'PATCH', '/point/admin-referral-programme'),
    ).toMatchObject({
      ...superAdminWrite,
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      handler: 'saveReferralProgramme',
    });

    expect(
      findRoute(inventory, 'GET', '/admin/credit-scores/config'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
    expect(
      findRoute(inventory, 'GET', '/point/admin-referral-programme'),
    ).toMatchObject(superAdminWrite);
    expect(
      findRoute(inventory, 'GET', '/point/referral-programme'),
    ).toMatchObject({ classification: 'public', roles: [] });
  });

  // #4703: the viewer member lists carry GET /user's guards, its rate limit
  // included (on the handler; their class guards are unchanged). GET /user
  // also spends the browser agent's budget (#5706 L1), which none of the
  // others is a WebMCP tool for.
  it('classifies the viewer member lists exactly like GET /user (#4703)', () => {
    const memberList = {
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    };
    expect(findRoute(inventory, 'GET', '/user')).toMatchObject({
      ...memberList,
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
        'RateLimitGuard',
      ],
    });
    for (const path of [
      '/admin/credit-scores',
      '/admin/wallets',
      '/admin/referrals',
      '/admin/product-access/{product}/grants',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject(memberList);
    }
  });

  // #5041: the missing-order claims list and one claim carry GET /user's
  // guards, rate limit included. The campaign preview and the deliverable
  // email list, which can page through member emails, are rate limited too.
  // All four are on the handler; the class guards are unchanged.
  it('classifies the #5041 viewer reads with their rate limit (#5041)', () => {
    const rateLimitedViewerRead = {
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    };
    // #5706 L1: the list is a WebMCP tool; its budget runs before the limit.
    expect(findRoute(inventory, 'GET', '/admin/missing-orders')).toMatchObject({
      ...rateLimitedViewerRead,
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
        'RateLimitGuard',
      ],
    });
    expect(
      findRoute(inventory, 'GET', '/admin/missing-orders/{id}'),
    ).toMatchObject(rateLimitedViewerRead);
    // #4232: member emails are Super Admin only; the limit is unchanged.
    expect(findRoute(inventory, 'GET', '/admin/emails/members')).toMatchObject({
      ...rateLimitedViewerRead,
      roles: ['superadmin'],
    });
    expect(
      findRoute(inventory, 'POST', '/admin/notification-campaigns/preview'),
    ).toMatchObject(rateLimitedViewerRead);
  });

  // #4361 (BE-02 slice 2): the MyCashback users counts carry the list's
  // guards, its rate limit included; the service keeps them head office only.
  it('classifies the MyCashback users summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/list-mycashback-users');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/list-mycashback-users/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/list-mycashback-users/summary',
      handler: 'listMyCashbackUsersSummary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminController',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 6): the category counts carry the category list's
  // guards (on the handler; OfferController has no class guards) and are
  // MCP-readable like it; global like the list, no country scope.
  it('classifies the category summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/offer/admin/category/list');
    const summary = findRoute(
      inventory,
      'GET',
      '/offer/admin/category/list/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/offer/admin/category/list/summary',
      handler: 'getAdminCategoryListSummary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'OfferController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 7b): the product reach carries the Product access
  // list's guards and, like it, is not MCP-readable; the service decides
  // which admin may read it, not a guard.
  it('classifies the product access summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/product-access');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/product-access/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/product-access/summary',
      handler: 'summary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminProductAccessController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 5): the fee coupon frames carry the coupon list's
  // guards; both are Thailand-only, refused in the service, not a guard.
  it('classifies the fee coupons summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/withdraw-fee-coupons');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/withdraw-fee-coupons/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/withdraw-fee-coupons/summary',
      handler: 'summary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'WithdrawFeeCouponsController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 7a): the market counts carry the Markets list's
  // guards and are MCP-readable like it; the service cuts them to each
  // admin's countries, not a guard.
  it('classifies the markets summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/market-availability');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/market-availability/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/market-availability/summary',
      handler: 'summary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminMarketAvailabilityController',
      guards: ['AuthAdminGuard', 'RolesGuard', 'WebMcpBudgetGuard'],
      roles: ['viewer'],
    });
  });

  // #4361 (BE-02 slice 8a): the membership counts carry the membership
  // list's guards (the class's superadmin); the service applies the list's
  // country scope, not a guard.
  it('classifies the membership summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/membership/users');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/membership/users/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/membership/users/summary',
      handler: 'getMembersSummary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'MembershipController',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #4361 (BE-02 slice 3): the conversion counts carry the conversion list's
  // guards, the class's and the handler's own AuthAdminGuard and RolesGuard,
  // and like it are MCP-readable; the service applies the list's filter and
  // country scope, not a guard.
  it('classifies the conversion summary exactly like its list (#4361)', () => {
    const list = findRoute(inventory, 'GET', '/admin/conversion-all');
    const summary = findRoute(
      inventory,
      'GET',
      '/admin/conversion-all/summary',
    );
    expect(summary).toEqual({
      ...list,
      path: '/admin/conversion-all/summary',
      handler: 'getConversionAllSummary',
    });
    expect(summary).toMatchObject({
      classification: 'role-gated',
      controller: 'AdminController',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
      ],
      roles: ['viewer'],
    });
  });

  // 2026-11-07, #5706 L1: the 12 routes behind the admin's WebMCP read tools
  // (viewer, country scoped as before, Admin MCP readable, read logs
  // unchanged) and the two summaries that mirror their lists spend the
  // browser agent's budget. WebMcpBudgetGuard only refuses, so each stays
  // role-gated at viewer; no route, path or count changes.
  it('classifies the WebMCP read routes with the agent budget (#5706 L1)', () => {
    for (const path of [
      '/admin/profile',
      '/offer/admin',
      '/offer/admin/{id}',
      '/user',
      '/admin/conversion-all',
      '/admin/conversion-all/summary',
      '/admin/withdraw-all',
      '/admin/missing-orders',
      '/admin/banner-home',
      '/point/admin-get-quest',
      '/admin/market-availability',
      '/admin/market-availability/summary',
      '/admin/get-fee-rate',
      '/admin/activity',
      // #5708 S18 slice 1.
      '/admin/dashboard/numbers',
      // #5708 S18 slice 2.
      '/admin/withdrawals/{id}',
      // #5708 S18 slice 3.
      '/admin/members/{id}/summary',
    ]) {
      const route = findRoute(inventory, 'GET', path);
      expect({ path, ...route }).toMatchObject({
        path,
        classification: 'role-gated',
        roles: ['viewer'],
      });
      expect(route.guards).toContain('WebMcpBudgetGuard');
    }
  });

  // 2026-11-07, #5708 S18 slice 1: the dashboard numbers behind the WebMCP
  // and Admin MCP tool get_dashboard_numbers. The class's sign-in and role
  // guards, then the agent budget, then the route's own limit; viewer. The
  // other dashboard reads keep exactly the class's guards.
  it('classifies the dashboard numbers as a viewer read with the agent budget and a rate limit (#5708)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/dashboard/numbers'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'DashboardController',
      handler: 'getNumbers',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
        'RateLimitGuard',
      ],
      roles: ['viewer'],
    });
    for (const path of [
      '/admin/dashboard/stats',
      '/admin/dashboard/summary',
      '/admin/dashboard/insights',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['viewer'],
      });
    }
  });

  // 2026-11-10, #5708 S18 slice 2: one redacted withdrawal behind
  // get_withdrawal_detail. Sign-in and role, then the agent budget, then
  // its own 60-a-minute limit; viewer. Account numbers never leave the API.
  it('classifies the withdrawal detail as a viewer read with the agent budget and a rate limit (#5708)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/withdrawals/{id}'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'WithdrawalDetailController',
      handler: 'getOne',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
        'RateLimitGuard',
      ],
      roles: ['viewer'],
    });
  });

  // 2026-11-10, #5708 S18 slice 3: one redacted member behind
  // get_member_summary. Sign-in and role, then the agent budget, then
  // its own 60-a-minute limit; viewer. Name, email, phone and account
  // never leave the API. A member outside the admin's markets is 404.
  it('classifies the member summary as a viewer read with the agent budget and a rate limit (#5708)', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/members/{id}/summary'),
    ).toMatchObject({
      classification: 'role-gated',
      controller: 'MemberSummaryController',
      handler: 'getOne',
      guards: [
        'AuthAdminGuard',
        'RolesGuard',
        'WebMcpBudgetGuard',
        'RateLimitGuard',
      ],
      roles: ['viewer'],
    });
  });
});
