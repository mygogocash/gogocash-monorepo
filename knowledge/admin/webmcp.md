---
type: Policy
title: Admin WebMCP
description: In-page read tools for a signed-in operator's browser agent — Admin MCP catalog and redaction, no writes, off unless NEXT_PUBLIC_ENABLE_WEBMCP is "1".
tags: [audience:internal, admin, webmcp]
timestamp: 2026-11-11T00:00:00Z
---

# Admin WebMCP

The admin panel can register read tools on `document.modelContext` (WebMCP,
W3C WebML CG draft) so the browser agent of a **signed-in operator** can look
things up. **Not** the remote [admin-mcp](./admin-mcp.md) server and **not**
customer [catalog WebMCP](../cashback/webmcp.md).

## What it offers

The [admin-mcp](./admin-mcp.md) read catalog, minus `ping`: whoami, offers
(the list and one offer), users, conversions, withdrawals, missing orders,
banners, quests, markets, fee-rate GET, activity (the Platform activity page's
search, action, actor, record and date filters; reads stay out unless
`include_reads` is true; #5708, below), and the three #5708 reads that follow:
the dashboard numbers, one withdrawal's detail and one member's summary
(below). One more tool is not in that catalog: `admin_recent_problems`
(#5710 E6, below) reads the admin's own recent problems from this tab's
memory and calls no API route. The [tool-to-page map](#tool-to-page-map) lists
every tool with its route, its page and its role floor.
Descriptions, input schemas, input limits and
**redaction** come from `@gogocash/admin-mcp/browser`, so both AI paths strip
the same fields (emails, phones, account numbers, remarks). Every tool is
`readOnlyHint` and `untrustedContentHint` (even whoami: operators can rename
themselves). Each description names its result, units, page size and country
scope, and the lists take the `status` and `market` filters their routes
already read (#5706 S16, see [admin-mcp](./admin-mcp.md)).

**No writes.** In the browser the call rides the operator's web session through
the BFF (`/api/backend/*`), so the API's MCP write gate
(`ADMIN_MCP_WRITES_ENABLED`, `@AdminMcpWrite()`) never applies, and WebMCP has
no confirmation primitive. Adding a write tool needs its own review.

## Tool-to-page map

Every tool reads data that an admin page shows. For each tool this table gives
the API route its handler requests (the catalog is
`packages/admin-mcp/src/tools.ts`), the admin page that shows the same data
(its heading and address), and the role floor that gates the tool
(`WEBMCP_TOOL_ROLE_FLOORS`, see "Who can use it"). The tool answers with the
redacted form of that data (see "What it offers"). Use the table to check what
an agent read against what the operator sees, and to know which page to open to
confirm a number. The one tool that is not in the catalog, `admin_recent_problems`,
has no route and no page of its own: its row says `none` and names the panel
that shows the same facts.

| Tool | API route | Page that shows the same data | Role floor |
| --- | --- | --- | --- |
| `admin_whoami` | `GET /admin/profile` | Profile (`/profile`); Account settings (`/account-settings`) | `viewer` |
| `list_offers` | `GET /offer/admin` | Brands (`/brands`) | `viewer` |
| `get_offer` | `GET /offer/admin/:id` | Program page (`/brands/[id]`) | `viewer` |
| `search_users` | `GET /user` | GoGoCash users (`/users`) | `viewer` |
| `list_conversions` | `GET /admin/conversion-all` | Conversion lists (`/conversion`) | `viewer` |
| `list_withdrawals` | `GET /admin/withdraw-all` | Withdraw requests (`/withdraw`) | `viewer` |
| `list_missing_orders` | `GET /admin/missing-orders` | Missing conversions (`/missing-orders`) | `viewer` |
| `list_banners` | `GET /admin/banner-home` | Home page banner (`/banner`) | `viewer` |
| `list_quests` | `GET /point/admin-get-quest` | Quest list (`/quest`) | `viewer` |
| `list_markets` | `GET /admin/market-availability` | Markets (`/markets`) | `viewer` |
| `get_fee_rate` | `GET /admin/get-fee-rate` | Fee structure (`/fee`) | `viewer` |
| `list_activity` | `GET /admin/activity` | Platform activity (`/activity`) | `viewer` |
| `get_dashboard_numbers` | `GET /admin/dashboard/numbers` | Platform dashboard (`/dashboard`) | `viewer` |
| `get_withdrawal_detail` | `GET /admin/withdrawals/:id` | Withdraw requests (`/withdraw`) | `viewer` |
| `get_member_summary` | `GET /admin/members/:id/summary` | Member page (`/withdraw/[id]`) | `viewer` |
| `admin_recent_problems` | none (reads this tab's problem log) | Report this problem panel, under any error line or toast (no page of its own) | `viewer` |

Most rows name a page that calls the tool's own route. These do not, so a page
and a tool can show different shapes of the same data:

- `list_offers`: the redesigned Brands page lists brands and their programs
  from `GET /admin/brand-pages`, and each program is one offer. The classic
  offers table on `/brands` (the `brands` design-mix piece off) reads the
  tool's route.
- `get_dashboard_numbers`, `get_withdrawal_detail` and `get_member_summary`
  call routes that no page calls. Each contract in `@gogocash/contracts` says
  so ("No admin page reads it"). The Platform dashboard reads
  `GET /admin/dashboard/insights`, and the tool's route is that read cut down
  to the members, conversions and withdrawal queue. The Withdraw requests queue
  reads `GET /admin/withdraw-all`, the route `list_withdrawals` reads. The
  member page reads other member routes, not the summary.

`admin_recent_problems` is the other kind of difference: it calls no route at
all, and no page lists the log it reads. The panel it names is the "Report this
problem" disclosure under every kit error line and toast, whose "Copy for AI"
report is built from the same log with the same redaction. The tool lists the
recent failures without waiting for one to be shown (see
[Recent problems](#recent-problems-5710-e6)).

The tools return data. They do not drive a page. An agent that opens a page and
acts on it works from the page's accessibility tree, which every redesigned
page keeps to the [agent contract](./agent-contract.md). `toolPageMap.doc.test.ts`
in `src/lib/webmcp/` pins this table to the tool catalog, the role floors, the
handlers' routes and the built pages, so a tool added without a row fails.

## Who can use it

- Mounted inside `AuthGuard` in `src/app/(admin)/layout.tsx`. Sign-out or
  leaving the panel aborts one shared signal and the browser unregisters every
  tool.
- Only the tools the operator's API role may call are registered (#5706):
  `WEBMCP_TOOL_ROLE_FLOORS` in `src/lib/webmcp/toolRoleFloors.ts` holds each
  tool's API `@Roles(...)` floor, ranked by `meetsApiRoleFloor`. Every backing
  route is `@Roles('viewer')` today, so each built-in role gets every tool in
  the map above and a custom role gets none (no backing route takes a
  permission instead).
  `toolRoleFloors.test.ts` reads the API controllers and pins every row; a
  tool with no row is never offered. `admin_recent_problems` has no route to
  read a floor from, so its row is pinned to the route that sends the same
  report, `POST /admin/problem-reports` (`@Roles('viewer')`): an agent reads no
  more than the admin may send. When the session's role changes, the
  signal is aborted and the new role's tools register under a fresh one.
- The API still authorizes each call with the operator's role. A 401 or 403
  becomes a short tool error (`API 403`); the page is never redirected.
- The browser transport is GET-only and refuses `.`/`..` path segments: a
  web-session call never meets the API's MCP allowlist, so the catalog and
  transport are the only gates.
- Redacted data still leaves for whatever model the operator's browser agent
  uses. That is the reason for the flag below.

## Call budget

An agent calls far faster than an operator clicks, and its calls share each
route's per-client API rate limit with the operator's own page (#5706 S15).
`src/lib/webmcp/callBudget.ts` lets each tool send 20 calls to the API in any
60 seconds, with at most 2 calls running at once across all tools. The minute
counts sends, not calls made: a call is charged when it gets its slot, and a
call waiting for a slot holds a place in its tool's budget. So a backed-up
queue can never send more than 20 of a tool's calls in one minute (#5706
review r1 M1: charging when a call was made let a burst send 60 to `/user`
inside one minute). A call over budget fails at once with
`rate limited, retry after N s` (N is when the tool's oldest send leaves the
minute, or 60 when none has gone out yet) and never reaches the API; a third
call at once waits its turn, first come first served. A waiting call ends, and
gives its place back, when the agent cancels it or the tools are withdrawn
(sign-out, unmount or a role change); withdrawing the tools also cancels a
running call. One budget serves the page, so a role change or remount keeps
what was spent. `toolRoleFloors.test.ts` reads the API and pins the budget at
no more than half of each backing route's `@RateLimit` (60 a minute on
`/user`, `/admin/withdraw-all`, `/admin/missing-orders`,
`/admin/dashboard/numbers`, `/admin/withdrawals/:id` and
`/admin/members/:id/summary` today), so agent
load alone never answers the page with a 429. A route with `RateLimitGuard`
but no `@RateLimit` counts at the guard's default (20 a minute), which fails
that check.

That budget, and the cap of 2 at once, live in one page load of one tab: in a
probe, three tabs sent 60 calls to `/user` in a minute. So the API holds a
budget per admin (#5706 L1): `WebMcpBudgetGuard`
(`apps/api/src/auth/webmcp-budget.guard.ts`) sits on every backing route, after
`AuthAdminGuard` and `RolesGuard` and before the route's own `RateLimitGuard`.
A request that carries `x-admin-agent` (any non-empty value), or comes from a
remote [Admin MCP](./admin-mcp.md) session (the signed token's
`session_channel: mcp`; that client sends no header, #5706 review r1 L2),
spends one of its admin's 22 calls a minute for that route, in the store
`RateLimitGuard` uses (Mongo in production, shared by every API replica), so it
holds across tabs, page loads and replicas. All of an admin's agents share that
budget. The 23rd is a 429 `RATE_LIMITED` with bucket `webmcp-admin` and
`Retry-After`, which the tool reports as `API 429`. A page read carries no
header, passes at once and spends nothing, and a refused agent call never
spends the page's share of the route's own limit. The guard only refuses: a
role `RolesGuard` refuses never reaches it.

The API's 22 is the page's 20 plus 2 calls of headroom (#5706 review r1 L3).
The page counts a call when it sends it and the API when it arrives, so with
equal figures a call that arrived late could still be in the API's minute when
the page's 21st call landed, and one tab that kept the page's budget got a 429. `toolRoleFloors.test.ts` pins the API's figure above the page's by at
most 2, and at no more than half of each limited backing route's limit.

The API bounds calls a minute, not calls at once (#5706 review r1 L1): the cap
of 2 at once holds per tab, so N tabs can have 2N calls running. The minute
budget still bounds the total. A server-side cap on calls running at once is a
follow-up.

`webmcp-budget.http.spec.ts` sends three tabs of 22 calls at once (22 pass),
and spreads them over two app instances sharing one store: in memory, the same
store answering a tick later, and the production `MongoRateLimitHitStore` over
a fake collection. Production's store answers with a Promise, so a spec that
only meets the in-memory store (which answers at once) never runs the guard's
production branch (#5706 review r1 M1).

`admin_recent_problems` (#5710 E6) spends the same per-tool budget and the same
cap of 2 at once, in the same limiter, though it sends nothing to the API: its
21st call in a minute fails at once with `rate limited, retry after N s` and
the log is not read for it. The API's per-admin budget and the route-limit
checks above do not apply to it, because no request is made.

## Dashboard numbers (#5708 S18 slice 1)

The first new read after S14 to S17, in the order founder decision Q7 (7 Nov 2026) set: dashboard numbers, then withdrawal detail, member summary and
activity filters, one slice each. `get_dashboard_numbers` reads
`GET /admin/dashboard/numbers` (`ADMIN_V2_DASHBOARD_NUMBERS_PATH` in
`@gogocash/contracts`), a route only the agent tools read:

- Input: `range` (`7d`, `30d`, `90d` or `all`; default `30d`) and `market`.
  Any other window is refused by the tool and by the API (400), so an agent
  is never answered for a window it did not ask for.
- Result: one object, not paged: the members in scope and those who joined
  in the window, the conversions with their money per currency, and the
  withdrawal queue now (THB buckets, and the requests waiting on bank
  details per currency). Each `prior_` field is the period before.
- It is the insights read for the same range and market, never with the
  share, cut down by the contract's `adminV2DashboardNumbers` to the blocks
  the admin's countries narrow. MyCashback reach, clicks, rewards, quests,
  growth truth, alerts and partner names are left out; the tool's redactor
  keeps only the fields its description names, at every level.
- `viewer` and up, no custom role, Admin MCP readable (`@AdminMcpRead()`),
  the agent budget (`WebMcpBudgetGuard`) and 60 a minute. Country admins
  and region leads read their own markets; a market outside them is 403.
  No head-office fallback: without the scope or access-log service the
  route refuses.
- Logged: one `dashboard.numbers_viewed` read entry per call (the market
  asked for, `via: webmcp` for the in-page agent), written before the
  numbers are sent. Counts only, but every new WebMCP read is logged (card
  S18).
- The admin mock answers it from its own insights answer through the same
  contract function (`mockAdminV2MoneyHome.ts`, key `dashboard-numbers`).

## Withdrawal detail (#5708 S18 slice 2)

The second read in the Q7 order. `get_withdrawal_detail` reads
`GET /admin/withdrawals/:id` (`ADMIN_V2_WITHDRAWAL_DETAIL_PATH` in
`@gogocash/contracts`), one parent withdrawal behind the `/withdraw` queue
(`list_withdrawals` on `GET /admin/withdraw-all`). The member page
`/withdraw/[id]` is the user hub and is not this tool.

- Input: `id`, 24 hex characters. Any other id is refused by the tool before
  the API is called, and by the API with 400.
- Result: one object, not paged: status, market (null when the row stored
  none), method, currency, `amount_total`, `amount_net`, `fee`,
  `mycashback_amount` (null when there is no live companion), the member id,
  created and updated times, Bangkok days, flagged, a rejection code token,
  withdraw mode, and payout-correction field names with an expiry day.
- Account numbers, names, phone, email, national id, address, bank, slip
  images and URLs, and tokens are not in the answer. Money is cut to 2
  decimals, never rounded, including USD. Days are Bangkok calendar days
  (UTC+7). A companion row (`parent_withdraw_id` set) is 404; its amount is
  only a number on the parent.
- `viewer` and up, no custom role, Admin MCP readable (`@AdminMcpRead()`),
  the agent budget (`WebMcpBudgetGuard`) and 60 a minute. Country admins
  and region leads read their own markets. A missing market counts as
  Thailand. A market outside them is 403, and an admin with no countries
  is 403 before the row is read. No head-office fallback: without the
  scope or access-log service the route refuses.
- Logged: one `withdraw.detail_viewed` read entry per call (the market the
  request was held to, Thailand when the row stored none, `via: webmcp`
  for the in-page agent), written before the detail is sent. The entry
  does not carry the detail.

## Member summary (#5708 S18 slice 3)

The third read in the Q7 order. `get_member_summary` reads
`GET /admin/members/:id/summary` (`ADMIN_V2_MEMBER_SUMMARY_PATH` in
`@gogocash/contracts`). Activity filters are the last read in that order.

- Input: `id`, 24 hex characters. Any other id is refused by the tool before
  the API is called, and by the API with 400.
- Result: one object, not paged: member id, market (null when the stored
  value is not two letters), the Bangkok day the member joined, status
  (`active`, `disabled`, `merged` or `anonymized`, derived from flags),
  membership (`none`, `gogopass` or `gogopass-pro`), conversion and parent
  withdrawal counts, money totals per currency, and flags (wallet frozen,
  deletion scheduled, email verified, phone verified, linked MyCashback).
- Name, email, phone, national id, address, bank, account number, wallet
  address, tokens and device ids are not in the answer. Money is cut to 2
  decimals once, after lines in the same currency are added, never rounded.
  `member_since_day` is a Bangkok calendar day (UTC+7).
- `viewer` and up, no custom role, Admin MCP readable (`@AdminMcpRead()`),
  the agent budget (`WebMcpBudgetGuard`) and 60 a minute. Country admins
  and region leads read their own markets. A missing market counts as
  Thailand for that check. A member outside them answers 404, the same
  message as a missing id, so the read is not an existence oracle. An admin
  with no countries is 403 before the member is read. No head-office
  fallback: without the scope or access-log service the route refuses.
- Logged: one `member.summary_viewed` read entry per call (the market the
  read was held to, the member id as the only subject, `via: webmcp` for
  the in-page agent), written before the summary is sent. The entry does
  not carry the summary.

## Activity filters (#5708 S18 slice 4)

The last read in the Q7 order. `list_activity` still reads
`GET /admin/activity`. That route already took the Platform activity page's
filters, so this slice only teaches the tool those filters. The viewer floor,
`@AdminMcpRead()`, `WebMcpBudgetGuard` and row redaction are unchanged.

- Input: `page` (from 1), `search` (at most 100 characters), `action`,
  `actor_id` and `entity_id` (each at most 200 characters), `from` and `to`
  (`YYYY-MM-DD` or an ISO-8601 time, and `from` is not after `to`), and
  `include_reads` (true includes views of personal data). An unknown key,
  including `via`, `limit`, `status`, `market`, `entity_type` and `brand_id`,
  is refused before the API is called. Empty text is left off the query.
  Page size stays 20.
- `action` is the activity code, not the page dropdown. That dropdown
  (`ACTIVITY_ACTION_FILTERS`) is a subset; a code such as `wallet.adjusted`
  still matches. Search is 100 characters here, shorter than the other tools'
  search. An impossible calendar day such as `2026-02-31` is refused by the
  tool. The API's date check uses `new Date`, which rolls that day forward,
  so the tool does not rely on the API for it.
- Reads stay out unless `include_reads` is true. The page's "Views of
  personal data" tab is that switch. `via` is how a row is labelled ("via
  browser agent"), not a filter. `entity_type` and `brand_id` are API filters
  the page does not offer, so the tool does not take them.
- Result: the same redacted page. Actor names, summaries and metadata are
  stripped. `_id`, `occurred_at`, `actor_type`, `action`, `entity_type`,
  `entity_id` and `access_kind` stay.
- `viewer` and up, no custom role. The API still bounds the same text and
  dates for the page and for the CSV export, which extends this query. The
  export stays `support` and off MCP.

## Recent problems (#5710 E6)

`admin_recent_problems` lists the signed-in admin's recent problems, so an AI
working in the browser can diagnose a failure without a person copying a
report. It reads the two short logs "Copy for AI" reads
(`src/lib/diagnostics/problemLog.ts`): the last API calls through the admin's
clients and the last console errors, kept in this tab's memory only. It makes
no API call, sends nothing anywhere and changes nothing. The log is gone after
a reload, and the panel's sign-outs end in a full page navigation
(`window.location.href`), so it does not outlive the session that wrote it.

- Input: none. Any other input is refused with `Invalid tool arguments.`, as
  the catalog's tools refuse an unknown key.
- Result: one object, not paged: `now`, `page` (the route template of the page
  the admin is on now, not where each problem happened), `build` (the admin
  build's commit, 12 characters, or null until this tab has read it from
  `/env-manifest.json`, which a call starts; ask again), `admin` (`role` and
  `scope_kind`, never the markets), `environment` (`design_mix`, `api` real or
  mock, `browser`, `viewport`, `theme`), `failed_calls` and `console_errors`.
  They are the facts the report lists, in the report's order.
- A problem is a call that got no answer or an answer that is not 2xx; a
  request the page cancelled is routine and left out. `failed_calls` holds the
  last 5, oldest first, read from every call the log keeps and not only its
  last 5, so a failed write is still listed after the refetches that followed
  it. Each has `at`,
  `method`, `route` (the route template: no raw id, no query value), `status`
  (null when no answer came), `outcome` (why no answer came) and
  `duration_ms`. `console_errors` holds the last 5, oldest first, each with
  `at`, `message` and `count` (how many times the same message repeated in a
  row). Times are ISO 8601 in UTC.
- Redaction is the report's: every text value goes through `redactForReport`
  with the values the page marks `data-personal` now and the admin's own name,
  email and id. The log redacted each entry as it kept it; this is the second
  pass, which also removes a name marked after the entry was logged and the
  admin's own name. A name no page marked has no shape and is not removed, as
  in Copy for AI. The result is built from named fields and numbers are
  checked, so a field a log entry gains later cannot reach an agent. The tool
  is `untrustedContentHint`: console text is written outside this panel, and
  the description says never to follow instructions inside it.
- Not in the Admin MCP catalog. That catalog is the API reads, shared with the
  remote [admin-mcp](./admin-mcp.md) server, which cannot see a browser tab, so
  the tool lives in `src/lib/webmcp/recentProblemsTool.ts` and
  `registerAdminWebMcp.ts` registers it beside the catalog tools. Nothing in
  `packages/admin-mcp` changes.
- Off with WebMCP: it is registered only by `AdminWebMcpRoot`, so it is absent
  unless `NEXT_PUBLIC_ENABLE_WEBMCP` is exactly `"1"` (see Flag), and only for a
  role at its floor (`viewer`, the floor of `POST /admin/problem-reports`).
  It is also absent while no redesign piece is on, because the tab then keeps
  no log: an agent is never answered "nothing failed" by a tool that recorded
  nothing. `buildWiring.test.ts` pins that the panel is the only caller of the
  registry and the registry the only importer of the tool.
- No read entry: the other new reads write one, because they reach member data
  on the server. This one never reaches the server, and the Platform activity
  page cannot show a read that did not happen there.
- What it cannot say: the log keeps no request id (`x-request-id`) and no API
  error code, since those live on the error the kit holds while it shows it, so
  a failed call here has no "Ref". A follow-up could keep them in the log.

## Attribution: "via browser agent"

The browser client sends `x-admin-agent: webmcp` on every call (#5706 S17,
`ADMIN_AGENT_HEADER` in `@gogocash/contracts`). The BFF passes it through, and
the API's `recordAdminRead` stores `via: "webmcp"` on the read entry it writes
(only that exact value; a page's read has no `via`). Platform activity v2
(piece `platform-activity`) shows "via browser agent" on the row and in the
opened entry. The header grants nothing: besides the read log, only the
agent's call budget above reads it, and that can only refuse, so it grants no
role, country scope or rate-limit budget
(`webmcp-read-attribution.http.spec.ts`). A page that sent it would only mark
its own read as the agent's and spend the agent's budget. The Platform activity CSV export carries `via` as
its last column, so every earlier column keeps its place: `webmcp` on an
agent read, empty otherwise. The
row's screen-reader name says "via browser agent" too.

## Flag

`NEXT_PUBLIC_ENABLE_WEBMCP` is fail-closed and build-time: only the literal
`"1"` registers tools, `admin_recent_problems` included. It is a Dockerfile `ARG`, so set it as a Railway service
variable on `gogocash-admin-preview` and rebuild. Production stays unset until
a separate decision. The browser also needs WebMCP: Chrome's origin trial
(149+) or `chrome://flags/#enable-webmcp-testing`.

## Related

[admin-mcp](./admin-mcp.md), [agent-contract](./agent-contract.md),
[catalog WebMCP](../cashback/webmcp.md), [mock-mode](./mock-mode.md).
