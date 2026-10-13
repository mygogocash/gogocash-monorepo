import { readFileSync } from 'node:fs';
import path from 'node:path';

import { DefaultValuePipe, ParseIntPipe, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleService } from '../admin/roles/admin-role.service';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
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
  describeRoutePipe,
  rolesGuardInjectsRoleService,
  verifyPreviewRouteInventory,
  type ApiRouteAdmin,
  type ApiRouteInventory,
} from './api-route-inventory';
import {
  buildInboundManifest,
  sweepInboundManifest,
  type InboundManifest,
} from './inbound-manifest';
import { buildRouteManifest, formatRouteManifest } from './route-manifest';
import {
  buildGetWriters,
  sweepFreezeRoutes,
  type FreezeManifest,
} from './freeze-manifest';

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
    // 2026-10-03 (#3114 S1): still role-gated, so no count moves, but it now
    // answers 410 ADD_CONVERSION_FROZEN for every body.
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
    // 2026-09-27: GoGoPass value preview adds GET
    // /customer-billing/gogopass/value-preview (+1 path, +1 total, +1
    // authenticated). Firebase + terms + per-member rate limit, like the
    // status read beside it. It reads only the caller's own withdrawal fees
    // and Quest awards, returns integer satang and points or no card, and
    // changes nothing.
    // 2026-09-27: GoGoPass admin console (slice C1) adds AdminGoGoPassController
    // with six GETs under /admin/gogopass (summary, members,
    // stale-verification, ledger, inbox-failures, redemptions): +1
    // controller, +6 paths, +6 total, +6 role_gated. `viewer` +
    // users:view, HQ scope only, every list read written to the admin access
    // log. There is no write route: RevenueCat rows change only at the
    // provider and the ledger is immutable.
    // 2026-09-26: brand-country pages add BrandPagesController at
    // /admin/brand-pages: GET list, GET /{brandId}/{country}, PATCH
    // /{brandId}/{country} and PUT /{brandId}/{country}/main-link (+1
    // controller, +3 paths, +4 total, +4 role_gated). Reads are `viewer`;
    // writes are `superadmin` with no catalog permission, the same bar as the
    // offer update they save through. Admin only; nothing customer-facing.
    // 2026-09-27: v2 Home engagement adds 13 routes on 10 paths (+6
    // controllers, +10 paths, +13 total, +4 public, +2 authenticated,
    // +7 role_gated), each named with its guards in the test below. Every
    // public one is display data behind a fail-closed switch read per request:
    //   DailyCheckinController (+1 controller; mounted by AppModule and by
    //     RewardedAdsModule for the ad boost), Terms-classified
    //     `current_required` (owner 2026-09-27: claiming needs the latest
    //     Terms, 428 otherwise).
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
    //     is off, so preview can seed a campaign first.
    //   FloatingWidgetController (+1 controller) — GET /floating-widget, rate
    //     limited 60/min; 200 `{widget:null}` while FLOATING_WIDGET_ENABLED is
    //     off (+1 public).
    //   FloatingWidgetAdminController (+1 controller) — GET /{market} at
    //     `viewer` + banner:view; PUT /{market} and POST /media at `support` +
    //     banner:manage (+2 paths, +3 role_gated).
    // 2026-09-27: in-app support chat plan, Wave 1 (S2 + S3) adds 7 routes
    // on 7 paths (+2 controllers, +7 paths, +7 total, +4 authenticated,
    // +3 role_gated), each named in the test below:
    //   CampaignUpdatesController (+1 controller) — the member's own
    //     "GoGoCash updates" feed. GET /notifications/updates, GET .../summary,
    //     GET .../{campaignId} and POST .../read: FirebaseAuthGuard +
    //     TermsAcceptanceGuard + RateLimitGuard, the subject from the token and
    //     never a user id in the route (+4 authenticated).
    //   AdminChannelUsageController (+1 controller) — GET /admin/channel-usage,
    //     `viewer` + `inbox:view`, aggregate counts only (+1 role_gated).
    //   POST /admin/notification-campaigns/{id}/approve — `approver` +
    //     `notification:approve`; the second-admin sign-off (+1 role_gated).
    //   POST /admin/notification-campaigns/{id}/retract — `support` +
    //     `notification:manage`, like cancel beside it (+1 role_gated).
    // 2026-09-27: in-app support chat S10 adds 6 routes on 5 paths
    // (+1 controller, +5 paths, +6 total, +4 authenticated, +2 role_gated),
    // each named in the test below:
    //   SupportChatController (+1 controller) — the member's own in-app
    //     support thread. GET /support/chat, GET and POST
    //     /support/chat/messages (one path) and POST /support/chat/read:
    //     FirebaseAuthGuard + TermsAcceptanceGuard + RateLimitGuard, keyed on
    //     the token's user and never a thread or user id in the route
    //     (+3 paths, +4 authenticated).
    //   POST /admin/customer-inbox/{threadId}/close and .../read — `support` +
    //     `inbox:manage`, like send beside them (+2 paths, +2 role_gated).
    // 2026-09-27: in-app support chat S14 adds POST
    //   /admin/customer-inbox/{threadId}/mute (+1 path, +1 total,
    //   +1 role_gated) — `support` + `inbox:manage` like send: pauses the
    //   member's in-app sends for at most 30 days (403 SUPPORT_CHAT_PAUSED),
    //   market-scoped and audited with ids only.
    // 2026-09-28: #2882 adds TrackingLinksController (+1 controller) with
    //   GET /admin/tracking-links (+1 path, +1 total, +1 role_gated) —
    //   `viewer` + RateLimitGuard like withdraw-all, market-scoped, every
    //   read audited as tracking_link.list_viewed.
    // 2026-09-28: #2886 adds FeatureStatusController (+1 controller) with
    //   GET /admin/feature-status (+1 path, +1 total, +1 role_gated) —
    //   `viewer`; booleans and fixed copy only, never a variable's value.
    // 2026-09-28: #2885 adds POST /involve/import-offer (+1 path, +1 total,
    //   +1 role_gated) — `superadmin` write, one Involve brand as a draft.
    // 2026-09-28: #2875 adds BrandGroupingController (+1 controller) with
    //   GET + POST /admin/brand-grouping, POST /admin/brand-grouping/preview
    //   and POST /admin/brand-grouping/{id}/undo (+3 paths, +4 total, +4
    //   role_gated) — all `superadmin`, no catalog permission.
    // 2026-09-28: #2889 adds AdminMoneyOperationsController (+1 controller)
    //   at /admin/money-operations with 8 routes on 8 paths (+8 total,
    //   +8 role_gated), each named in the test below. Money and attribution
    //   decisions that needed a developer script: held conversions, contested
    //   MyCashback ownership, Involve refresh from partner. Every write is
    //   preview → confirm → idempotent apply, HQ-only, audited.
    // 2026-10-07: #3108 adds GET /admin/money-operations/unclaimed-conversions
    //   (+1 path, +1 total, +1 role_gated) — viewer alias of held-conversions
    //   for Conversion management → Unclaimed / to check.
    // 2026-09-28: #2835 adds ShopLinksController (+1 controller) at
    //   /admin/shop-links: GET and POST /, GET /programmes, GET and PATCH
    //   /{id} (+3 paths, +5 total, +5 role_gated). Reads are `viewer`;
    //   writes are `superadmin` with no catalog permission, like the brand
    //   pages. Admin only; nothing customer-facing reads shop links yet.
    // 2026-09-29: #2835 Xtra import adds POST /admin/shop-links/xtra-import
    //   and POST /admin/shop-links/xtra-import/preview (+2 paths, +2 total,
    //   +2 role_gated), both `superadmin`. Preview writes nothing; apply
    //   needs the preview's plan_hash and confirm: true.
    // 2026-09-29: #2586 adds GET /point/quest-tasks/{questId}/referral-earnings
    //   (+1 path, +1 total, +1 role_gated) — `viewer`, like the insights route
    //   beside it and under the same country scope: a quest's referral rules
    //   and who earned what. Read only.
    // 2026-10-02: #3123 adds SolanaAdminController (+1 controller) at
    //   /withdraw/solana/admin with POST /allowlist and DELETE
    //   /allowlist/{user_id} (+2 paths, +2 total, +2 role_gated), both
    //   `superadmin` with no catalog permission (contract v0 §7.3). Who may
    //   withdraw USDC at all; every change is audited in the same
    //   transaction and alerted. Reachable while the rail is off.
    // 2026-10-03: #2587 (founder decision: paste-to-resolve requires
    //   sign-in) puts POST /golink/preview behind GoLinkPreviewSignInGuard,
    //   which runs FirebaseAuthGuard + TermsAcceptanceGuard only while
    //   GOLINK_PREVIEW_REQUIRE_SIGNIN is the literal `1` (read per request).
    //   The inventory is static metadata and cannot read the flag, so the
    //   route stays counted `public`, which is its default (flag unset) and
    //   the conservative answer. No count moves.
    // 2026-10-03: #2875 adds GET /brand/{id}/delete-warnings (+1 path, +1
    //   total, +1 role_gated), `support` with brands:manage like DELETE
    //   /brand/{id}. Read only: it warns that a brand emptied by a grouping
    //   move can no longer be restored exactly by that grouping's Undo.
    // 2026-10-04: #3130 slice C adds UntaggedOrdersAdminController (+1
    //   controller) with GET /admin/untagged-orders/weekly (+1 path, +1
    //   total, +1 role_gated) — `viewer`, HQ-only in the controller. Counts
    //   of orders with no member tag per shop per Bangkok ISO week; no order
    //   number, no member id. Read only.
    // 2026-10-04: #3112 ("Partner allows cashback" has no default) makes the
    //   go-live writes answer 409 CASHBACK_ALLOWED_UNANSWERED until it is
    //   answered: POST /admin/offer/{id}/approve (which now also takes an
    //   optional `cashback_allowed` boolean), PATCH /admin/update-offer/{id}
    //   when it switches a link on (also takes `cashback_allowed`), POST
    //   /brand/{id}/integrations and PATCH /brand/{id}/integrations/
    //   {integrationId}. Same guards and roles. No count moves. Approve and
    //   POST /brand/{id}/integrations (managed attach, also an optional
    //   `cashback_allowed`) save the answer only while none is stored, and
    //   answer 409 CASHBACK_ALLOWED_ALREADY_ANSWERED for a different one.
    // 2026-10-07: #3103 claim-attach for held `unattributed_manual_link`
    //   rows — POST /admin/claim-attach-conversion (+1 path, +1 total, +1
    //   role_gated), `approver` + conversion:manage like quarantine release.
    //   Attaches a member via the missing-order claim path; does not mint.
    // 2026-10-07: #3100 adds GET /point/catchup-purchase-ggq (+1 path, +1
    //   total, +1 role_gated) — superadmin dry-run list of approved purchases
    //   that still owe GGQ points. Read only; apply stays on the CLI.
    // 2026-10-07: #3132 / #3127 H1 adds UniversalSearchController (+1
    //   controller) with GET /admin/universal-search (+1 path, +1 total, +1
    //   role_gated) — `viewer` + RateLimitGuard; seed+expand read of order /
    //   partner / claim / member into a linked chain. Audited as
    //   universal_search.viewed. No writes.
    // 2026-10-07: #3108 adds GET /admin/money-operations/unclaimed-conversions
    //   (+1 path, +1 total, +1 role_gated) — viewer alias of held-conversions.
    // 2026-10-11: saved shops and saved products add SavedController (+1
    //   controller) with GET /saved/shops, PUT and DELETE /saved/shops/
    //   {shopId}, GET /saved/products, PUT and DELETE /saved/products/{ref}
    //   (+4 paths, +6 total, +6 authenticated). Member routes: Firebase auth,
    //   Terms `current_required`, per-member rate limit; the writes are
    //   idempotent saves and unsaves of the caller's own rows.
    expect(inventory.counts).toEqual({
      // main after #2466+#2302: 537/81/463/86/120. #2467 adds POST
      // /v1/partner/events (+1 controller, +1 path, +1 total, +1 public).
      // Merge of main (in-app support chat: 571/87/494/92/133/339) and the
      // v2 Home engagement delta above (+13 total, +6 controllers, +10 paths,
      // +4 public, +2 authenticated, +7 role_gated).
      // Merge of main (584/93/504/96/135/346, above) and the GoGoPass delta
      // (value preview + admin console: +7 total, +1 controller, +7 paths,
      // +0 public, +1 authenticated, +6 role_gated).
      // main after #3103: 624/102/540/96/136/385. #3100 catch-up GET adds
      // +1 path / +1 total / +1 role_gated on PointController. #3132 adds
      // +1 controller / +1 path / +1 total / +1 role_gated for universal-search
      // → 626/103/542/387. #3108 Unclaimed alias adds another +1 path / +1
      // total / +1 role_gated → 627/103/543/388. #3131 adds RejectionReasonAdmin
      // controller (+1) with GET unmapped + POST map (+2 paths / +2 total /
      // +2 role_gated) → 629/104/545/390. Saved shops and products add +1
      // controller / +4 paths / +6 total / +6 authenticated → 635/105/549/142.
      total: 635,
      controllers: 105,
      paths: 549,
      public: 96,
      authenticated: 142,
      role_gated: 390,
      partner_scoped: 1,
      internal: 6,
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

  // #2889 / #3108: the nine money-operation routes counted above (held list +
  // Unclaimed alias). Reads of the held/unclaimed list are `viewer`; every
  // preview and write sits above it, and the month-wide Involve apply sits at
  // `superadmin` like the task it wraps.
  it('classifies the admin money-operation routes', () => {
    const admin = ['AuthAdminGuard', 'RolesGuard'];
    for (const [method, path, role] of [
      ['GET', '/admin/money-operations/held-conversions', 'viewer'],
      ['GET', '/admin/money-operations/unclaimed-conversions', 'viewer'],
      ['POST', '/admin/money-operations/held-conversions/preview', 'approver'],
      ['POST', '/admin/money-operations/held-conversions/decide', 'approver'],
      ['GET', '/admin/money-operations/mycashback/stranded', 'approver'],
      ['POST', '/admin/money-operations/mycashback/preview', 'approver'],
      ['POST', '/admin/money-operations/mycashback/adjudicate', 'approver'],
      ['POST', '/admin/money-operations/involve-refresh/preview', 'approver'],
      ['POST', '/admin/money-operations/involve-refresh/apply', 'superadmin'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: admin,
        roles: [role],
      });
    }
  });

  // #3130 slice C: the untagged-order weekly counts are a `viewer` read;
  // the controller refuses anyone below head office.
  it('classifies the untagged-orders weekly route', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/untagged-orders/weekly'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
  });

  // #3100: dry-run GGQ catch-up list — superadmin read; apply stays on the CLI.
  it('classifies the purchase GGQ catch-up dry-run route', () => {
    expect(
      findRoute(inventory, 'GET', '/point/catchup-purchase-ggq'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['superadmin'],
    });
  });

  // #3132 / #3127 H1: one admin search box — order / partner / claim /
  // member → linked chain. Read only; RateLimitGuard like tracking-links.
  it('classifies the admin universal-search route', () => {
    expect(
      findRoute(inventory, 'GET', '/admin/universal-search'),
    ).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard', 'RateLimitGuard'],
      roles: ['viewer'],
    });
  });

  // #3123: the Solana allowlist writes (contract v0 §7.3) are `superadmin`
  // only: who may withdraw USDC, and the wallet a member is pinned to.
  it('classifies the Solana allowlist admin routes', () => {
    for (const [method, path] of [
      ['POST', '/withdraw/solana/admin/allowlist'],
      ['DELETE', '/withdraw/solana/admin/allowlist/{user_id}'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['superadmin'],
      });
    }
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

  // 2026-09-27 v2 Home engagement: the thirteen routes counted above, with the
  // guards and roles they must keep. The public reads carry only the rate
  // limiter; the member routes resolve the subject from the token; the admin
  // writes sit above `viewer`.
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

  // Saved shops and saved products: the six routes counted above. Every one is
  // a member route behind the full member guard stack with a per-member rate
  // budget; the four writes share one bucket and refuse during maintenance.
  it('classifies the saved shops and saved products routes', () => {
    const member = [
      'FirebaseAuthGuard',
      'TermsAcceptanceGuard',
      'RateLimitGuard',
    ];
    for (const [method, path, bucket, max, maxPerClient, maintenance] of [
      ['GET', '/saved/shops', 'saved:shops-list', 30, 120, 'allow'],
      ['PUT', '/saved/shops/{shopId}', 'saved:write', 60, 240, 'refuse'],
      ['DELETE', '/saved/shops/{shopId}', 'saved:write', 60, 240, 'refuse'],
      ['GET', '/saved/products', 'saved:products-list', 30, 120, 'allow'],
      ['PUT', '/saved/products/{ref}', 'saved:write', 60, 240, 'refuse'],
      ['DELETE', '/saved/products/{ref}', 'saved:write', 60, 240, 'refuse'],
    ] as const) {
      expect(findRoute(inventory, method, path)).toMatchObject({
        controller: 'SavedController',
        classification: 'authenticated',
        guards: member,
        roles: [],
        rate_limit: {
          window_ms: 60_000,
          max,
          bucket,
          max_per_client: maxPerClient,
        },
        maintenance,
      });
    }
  });

  // 2026-09-27 in-app support chat plan, Wave 1: the seven routes counted
  // above, with the guards and roles they must keep.
  it('classifies the in-app updates, campaign approve/retract and channel-usage routes', () => {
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
    expect(findRoute(inventory, 'GET', '/admin/channel-usage')).toMatchObject({
      classification: 'role-gated',
      guards: ['AuthAdminGuard', 'RolesGuard'],
      roles: ['viewer'],
    });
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
  });

  // 2026-09-27 in-app support chat S10 (six routes) and S14 (mute), counted above.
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
      // S14 staff mute.
      '/admin/customer-inbox/{threadId}/mute',
    ]) {
      expect(findRoute(inventory, 'POST', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['support'],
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

  // #2464 / #2465 / #2467: Sponsor MVP-E board + MVP-S OpenQuok webhook.
  it('classifies POST /withdraw/distribute-quest-rank as role-gated', () => {
    expect(
      findRoute(inventory, 'POST', '/withdraw/distribute-quest-rank'),
    ).toMatchObject({ classification: 'role-gated' });
  });

  it('flags the routes that verify a signature over the raw body (#3039)', () => {
    // The cutover's inbound hold must store these requests byte-exact.
    expect(inventory.schema).toBe('gogocash.api-route-inventory.v4');
    expect(
      inventory.routes
        .filter((route) => route.raw_body)
        .map((route) => `${route.method} ${route.path}`),
    ).toEqual([
      'GET /ads/rewarded/ssv',
      'POST /ads/rewarded/ssv',
      'POST /commerce/payments/stripe/webhook',
      'POST /customer-billing/webhooks/revenuecat',
      'POST /spend/bank-link/callbacks',
      'POST /v1/partner/events',
      'POST /webhooks/facebook-messenger',
      'POST /webhooks/line-messaging',
    ]);
    expect(
      findRoute(inventory, 'GET', '/webhooks/facebook-messenger').raw_body,
    ).toBe(false);
  });

  it('records each route in registration order (migration P2/W0 route manifest)', () => {
    // Express matches overlapping paths in the order Nest registers them, so
    // the gateway's matcher replays this order rather than the sorted one.
    const indexes = inventory.routes.map((route) => route.registration_index);
    expect([...indexes].sort((a, b) => a - b)).toEqual(
      indexes.map((_, position) => position),
    );
    const order = (method: string, routePath: string) =>
      findRoute(inventory, method, routePath).registration_index;
    // Declaration order inside one controller is registration order.
    expect(order('POST', '/auth/refresh')).toBeLessThan(
      order('POST', '/auth/register'),
    );
  });

  it('records the budget RateLimitGuard applies to each route (migration P2/W0 route manifest)', () => {
    for (const route of inventory.routes) {
      expect({
        route: `${route.method} ${route.path}`,
        limited: route.rate_limit !== null,
      }).toEqual({
        route: `${route.method} ${route.path}`,
        limited: route.guards.includes('RateLimitGuard'),
      });
    }
    expect(findRoute(inventory, 'POST', '/auth/register').rate_limit).toEqual({
      window_ms: 60_000,
      max: 10,
      bucket: null,
      max_per_client: null,
    });
    expect(
      findRoute(inventory, 'POST', '/ads/rewarded/permit').rate_limit,
    ).toEqual({
      window_ms: 60_000,
      max: 10,
      bucket: 'ads:rewarded-permit',
      max_per_client: 60,
    });
    expect(findRoute(inventory, 'GET', '/ads/rewarded/ssv').rate_limit).toEqual(
      findRoute(inventory, 'POST', '/ads/rewarded/ssv').rate_limit,
    );
    // A class-level @RateLimit applies to every handler without its own, as
    // RateLimitGuard reads handler metadata first, then class metadata. Each
    // route keeps its own bucket.
    for (const path of [
      '/tasks/update-offers/{id}',
      '/tasks/update-conversions-paid-to-approved/{id}',
    ]) {
      expect(findRoute(inventory, 'GET', path).rate_limit).toEqual({
        window_ms: 60_000,
        max: 10,
        bucket: null,
        max_per_client: null,
      });
    }
    expect(
      findRoute(inventory, 'POST', '/admin/involve-xtra/sync-shops').rate_limit,
    ).toMatchObject({ max: 10, bucket: null });
    expect(
      findRoute(inventory, 'GET', '/admin/universal-search').rate_limit,
    ).toMatchObject({ max: 60, bucket: null });
    expect(
      findRoute(inventory, 'GET', '/admin/tracking-links').rate_limit,
    ).toMatchObject({ max: 60, bucket: null });
  });

  it('matches the committed route manifest the gateway routes by (migration P2/W0)', () => {
    // Regenerate with `npm run audit:route-manifest -w gogocash-api`.
    const committed = readFileSync(
      path.resolve(
        __dirname,
        '../../../../packages/api-contract/route-manifest.json',
      ),
      'utf8',
    );
    expect(committed).toBe(formatRouteManifest(buildRouteManifest(inventory)));
  });

  it('records what AuthAdminGuard and RolesGuard read for every role-gated W1 op (migration W1 admin API)', () => {
    // The admin-api Worker ports both guards from these facts, so each one is
    // pinned here as well as in the committed manifest. AdminRoleService is
    // wired into the flash-sale, floating-widget, app-open-popup and admin
    // modules only: elsewhere a custom role never passes on permission.
    const admin = (
      roleService: boolean,
      overrides: Partial<ApiRouteAdmin> = {},
    ): ApiRouteAdmin => ({
      permissions: [],
      mcp_read: false,
      mcp_write: false,
      read_operation: false,
      write_operation: false,
      native_write_capability: null,
      money_approval: null,
      role_service: roleService,
      ...overrides,
    });
    const view = { permissions: ['banner:view'] };
    const banner = { permissions: ['banner:manage'] };
    const brands = { permissions: ['brands:manage'] };
    const expected: Record<string, [string, ApiRouteAdmin]> = {
      'GET /admin/home-layout': ['viewer', admin(false)],
      'PUT /admin/home-layout': [
        'superadmin',
        admin(false, { native_write_capability: 'market.home_layout' }),
      ],
      'GET /admin/app-chrome': ['viewer', admin(false)],
      'PATCH /admin/app-chrome': [
        'superadmin',
        admin(false, { native_write_capability: 'market.app_chrome' }),
      ],
      'GET /admin/auth-provider-availability': ['viewer', admin(false)],
      'PATCH /admin/auth-provider-availability': [
        'superadmin',
        admin(false, { native_write_capability: 'auth.provider_availability' }),
      ],
      'GET /admin/app-open-popups': ['viewer', admin(true)],
      'PUT /admin/app-open-popups': ['support', admin(true, banner)],
      'POST /admin/app-open-popups/media': ['support', admin(true, banner)],
      'GET /admin/floating-widget/{market}': ['viewer', admin(true, view)],
      'PUT /admin/floating-widget/{market}': ['support', admin(true, banner)],
      'POST /admin/floating-widget/media': ['support', admin(true, banner)],
      'GET /admin/flash-sales': ['viewer', admin(true, view)],
      'POST /admin/flash-sales': ['support', admin(true, banner)],
      'PUT /admin/flash-sales/{id}': ['support', admin(true, banner)],
      'DELETE /admin/flash-sales/{id}': ['support', admin(true, banner)],
      'GET /admin/countries': ['viewer', admin(false)],
      'POST /admin/countries': [
        'superadmin',
        admin(false, { native_write_capability: 'market.country_create' }),
      ],
      'GET /admin/landing-rails': ['viewer', admin(true)],
      'PUT /admin/landing-rails': ['approver', admin(true, brands)],
      'GET /admin/market-availability': [
        'viewer',
        admin(false, { mcp_read: true }),
      ],
      'PATCH /admin/market-availability': [
        'superadmin',
        admin(false, { native_write_capability: 'market.availability' }),
      ],
      'GET /admin/top-brands': ['viewer', admin(true)],
      'PUT /admin/top-brands': [
        'approver',
        admin(true, { ...brands, mcp_write: true }),
      ],
      'GET /admin/banner-home': ['viewer', admin(true, { mcp_read: true })],
      'POST /admin/banner-home': ['support', admin(true, banner)],
      'GET /admin/banner-specific-page/{target}': ['viewer', admin(true)],
      'POST /admin/banner-specific-page/{target}': [
        'support',
        admin(true, banner),
      ],
      'GET /admin/banner-all-brand-page': ['viewer', admin(true)],
      'POST /admin/banner-all-brand-page': ['support', admin(true, banner)],
    };
    const waves = JSON.parse(
      readFileSync(
        path.resolve(__dirname, '../../../../packages/api-contract/waves.json'),
        'utf8',
      ),
    ) as { waves: { W1: { ops: string[] } } };
    const roleGated = waves.waves.W1.ops.filter(
      (op) =>
        inventory.routes.find((route) => `${route.method} ${route.path}` === op)
          ?.classification === 'role-gated',
    );
    expect(roleGated.sort()).toEqual(Object.keys(expected).sort());
    for (const [op, [role, adminFacts]] of Object.entries(expected)) {
      const [method, routePath] = op.split(' ');
      const route = findRoute(inventory, method, routePath);
      expect({ op, roles: route.roles, admin: route.admin }).toEqual({
        op,
        roles: [role],
        admin: adminFacts,
      });
    }
  });

  it('records admin metadata exactly on AuthAdminGuard routes and money approval where declared (route manifest v2)', () => {
    for (const route of inventory.routes) {
      expect({
        route: `${route.method} ${route.path}`,
        admin: route.admin !== null,
        roleService: route.admin?.role_service !== null,
      }).toEqual({
        route: `${route.method} ${route.path}`,
        admin: route.guards.includes('AuthAdminGuard'),
        roleService:
          !route.guards.includes('AuthAdminGuard') ||
          route.guards.includes('RolesGuard'),
      });
    }
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/approve').admin,
    ).toMatchObject({ money_approval: 'route' });
    expect(
      findRoute(inventory, 'PATCH', '/admin/update-request-withdraw').admin,
    ).toMatchObject({ money_approval: 'handler' });
    expect(
      findRoute(inventory, 'POST', '/withdraw/check-admin/{userId}').admin,
    ).toMatchObject({ read_operation: true, write_operation: false });
    expect(
      findRoute(inventory, 'GET', '/tasks/update-offers/{id}').admin,
    ).toMatchObject({ read_operation: false, write_operation: true });
  });

  it("records each route's default status, body and query inputs and their explicit pipes (route manifest v2)", () => {
    // POST is 201 and everything else 200, unless @HttpCode says otherwise.
    expect(
      findRoute(inventory, 'POST', '/admin/flash-sales').default_status,
    ).toBe(201);
    expect(
      findRoute(inventory, 'PUT', '/admin/home-layout').default_status,
    ).toBe(200);
    expect(
      findRoute(inventory, 'POST', '/support/chat/read').default_status,
    ).toBe(204);
    expect(
      findRoute(inventory, 'POST', '/user/referral-step').default_status,
    ).toBe(202);
    expect(
      findRoute(
        inventory,
        'DELETE',
        '/withdraw/solana/admin/allowlist/{user_id}',
      ).default_status,
    ).toBe(204);

    // The explicit param pipe Nest runs after the global ValidationPipe.
    expect(findRoute(inventory, 'PUT', '/admin/home-layout').body).toEqual([
      {
        key: null,
        type: 'ReplaceHomeLayoutDto',
        pipes: [
          {
            name: 'ValidationPipe',
            options: {
              forbidNonWhitelisted: true,
              forbidUnknownValues: false,
              transform: true,
              whitelist: true,
            },
          },
        ],
      },
    ]);
    // Only the global pipe: the DTO name is what the Worker validates against.
    expect(findRoute(inventory, 'POST', '/admin/flash-sales').body).toEqual([
      { key: null, type: 'FlashSaleCampaignDto', pipes: [] },
    ]);
    expect(findRoute(inventory, 'GET', '/admin/flash-sales').query).toEqual([
      { key: null, type: 'ListFlashSalesQueryDto', pipes: [] },
    ]);
    // A keyed query with a String metatype: Nest coerces it with String().
    expect(findRoute(inventory, 'GET', '/admin/home-layout').query).toEqual([
      { key: 'market', type: 'String', pipes: [] },
    ]);
    expect(findRoute(inventory, 'GET', '/admin/home-layout').body).toEqual([]);
    expect(findRoute(inventory, 'GET', '/admin/emails/members').query).toEqual([
      { key: 'market', type: 'String', pipes: [] },
      {
        key: 'page',
        type: 'Number',
        pipes: [
          { name: 'DefaultValuePipe', options: { defaultValue: 1 } },
          { name: 'ParseIntPipe', options: null },
        ],
      },
      {
        key: 'limit',
        type: 'Number',
        pipes: [
          { name: 'DefaultValuePipe', options: { defaultValue: 50 } },
          { name: 'ParseIntPipe', options: null },
        ],
      },
    ]);
  });

  it('describes only the pipes it can carry, and fails closed on the rest', () => {
    expect(describeRoutePipe(ParseIntPipe)).toEqual({
      name: 'ParseIntPipe',
      options: null,
    });
    expect(describeRoutePipe(new ValidationPipe())).toEqual({
      name: 'ValidationPipe',
      options: { forbidUnknownValues: false, transform: false },
    });
    expect(
      describeRoutePipe(
        new ValidationPipe({
          transform: true,
          errorHttpStatusCode: 422,
          disableErrorMessages: true,
          transformOptions: { enableImplicitConversion: true },
        }),
      ),
    ).toEqual({
      name: 'ValidationPipe',
      options: {
        disableErrorMessages: true,
        errorHttpStatusCode: 422,
        forbidUnknownValues: false,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      },
    });
    const unsupported = [
      new ValidationPipe({ exceptionFactory: () => new Error('custom') }),
      new ValidationPipe({ expectedType: Object }),
      new (class StrictValidationPipe extends ValidationPipe {})(),
      new ParseIntPipe(),
      new DefaultValuePipe(() => 1),
      { transform: (value: unknown) => value },
    ];
    for (const pipe of unsupported) {
      expect(() => describeRoutePipe(pipe)).toThrow(
        expect.objectContaining({ code: 'UNSUPPORTED_ROUTE_METADATA' }),
      );
    }
  });

  it('reads AdminRoleService from the RolesGuard Nest resolved, and fails closed when it resolved none', () => {
    const injectables = (dependencies?: Array<{ token: unknown }>) =>
      new Map([[RolesGuard, { getCtorMetadata: () => dependencies as never }]]);
    expect(
      rolesGuardInjectsRoleService(
        injectables([{ token: Reflector }, { token: AdminRoleService }]),
      ),
    ).toBe(true);
    expect(
      rolesGuardInjectsRoleService(injectables([{ token: Reflector }])),
    ).toBe(false);
    for (const unresolved of [new Map(), injectables(), injectables([])]) {
      expect(() => rolesGuardInjectsRoleService(unresolved)).toThrow(
        expect.objectContaining({ code: 'UNSUPPORTED_ROUTE_METADATA' }),
      );
    }
  });

  it('classifies every inbound provider route, matching the committed manifest (#3039)', () => {
    // Regenerate with `npm run audit:inbound-manifest -w gogocash-api`.
    const committed = JSON.parse(
      readFileSync(
        path.resolve(
          __dirname,
          '../../../../docs/migration/inbound-manifest.json',
        ),
        'utf8',
      ),
    ) as InboundManifest;
    expect(sweepInboundManifest(inventory, committed)).toEqual([]);
    expect(buildInboundManifest(inventory)).toEqual(committed);
    expect(new Set(committed.routes.map((row) => row.provider))).toEqual(
      new Set([
        'accesstrade',
        'admob-ssv',
        'facebook-messenger',
        'involve',
        'line',
        'optimise',
        'partner-ingest',
        'revenuecat',
        'saltedge',
        'sponsor-partner-events',
        'stripe',
      ]),
    );
  });

  it('lists every GET route the maintenance guard does not allow, matching the committed freeze manifest (#3011)', () => {
    // Regenerate with `npm run audit:freeze-manifest -w gogocash-api`. The
    // source half is pinned in freeze-manifest.sweep.spec.ts without a boot.
    const committed = JSON.parse(
      readFileSync(
        path.resolve(
          __dirname,
          '../../../../docs/migration/freeze-manifest.json',
        ),
        'utf8',
      ),
    ) as FreezeManifest;
    expect(sweepFreezeRoutes(inventory, committed)).toEqual([]);
    expect(buildGetWriters(inventory)).toEqual(committed.get_writers);
    expect(
      committed.get_writers.find(
        (row) => row.key === 'GET /tasks/update-points/{id}',
      )?.maintenance,
    ).toBe('refuse');
    expect(
      committed.get_writers.find((row) => row.key === 'GET /involve/postback')
        ?.maintenance,
    ).toBe('exempt');
  });

  it('records what the maintenance guard does to each route (#3040)', () => {
    const keys = (maintenance: string) =>
      inventory.routes
        .filter((route) => route.maintenance === maintenance)
        .map((route) => `${route.method} ${route.path}`);
    // Shop Now and click-out answer 504, never the frozen-shop 503.
    expect(keys('clickout')).toEqual([
      'POST /affiliate/tracking-link',
      'POST /affiliate/tracking-link/status',
      'POST /involve/manual-click',
      'POST /involve/xtra-click',
    ]);
    // Held provider callbacks, SSV redemption and the session refresh stay
    // open. RevenueCat and Stripe are refused so their retries land after.
    expect(keys('exempt')).toEqual([
      'GET /accesstrade/postback',
      'GET /ads/rewarded/ssv',
      'GET /involve/postback',
      'GET /optimise/postback',
      'POST /accesstrade/postback',
      'POST /ads/rewarded/ssv',
      'POST /auth/refresh',
      'POST /optimise/postback',
      'POST /partner/v1/events',
      'POST /spend/bank-link/callbacks',
      'POST /v1/partner/events',
      'POST /webhooks/facebook-messenger',
      'POST /webhooks/line-messaging',
    ]);
    expect(
      findRoute(inventory, 'POST', '/commerce/payments/stripe/webhook')
        .maintenance,
    ).toBe('refuse');
    expect(
      findRoute(inventory, 'GET', '/tasks/update-points/{id}').maintenance,
    ).toBe('refuse');
    expect(findRoute(inventory, 'GET', '/offer/{id}').maintenance).toBe(
      'allow',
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

  it('classifies representative public, member, role, partner, and internal routes', () => {
    expect(findRoute(inventory, 'GET', '/robots.txt')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/admin/login')).toMatchObject({
      classification: 'public',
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
    for (const path of [
      '/admin/gogopass/summary',
      '/admin/gogopass/members',
      '/admin/gogopass/stale-verification',
      '/admin/gogopass/ledger',
      '/admin/gogopass/inbox-failures',
      '/admin/gogopass/redemptions',
    ]) {
      expect(findRoute(inventory, 'GET', path)).toMatchObject({
        classification: 'role-gated',
        guards: ['AuthAdminGuard', 'RolesGuard'],
        roles: ['viewer'],
      });
    }
    expect(
      inventory.routes.filter(
        (route) =>
          route.path.startsWith('/admin/gogopass/') && route.method !== 'GET',
      ),
    ).toEqual([]);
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
      findRoute(inventory, 'GET', '/customer-billing/gogopass/value-preview'),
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
    expect(findRoute(inventory, 'GET', '/countries')).toMatchObject({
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
});
