---
type: Policy
title: Admin MCP
description: Cloudflare-hosted operator MCP — Access OAuth, Railway session exchange, no money-path tools by default.
tags: [audience:internal, admin]
timestamp: 2026-11-07T00:00:00Z
---

# Admin MCP

Remote operator tools for the admin panel. **Not** `@gogocash/gototrack-mcp` and **not** catalog WebMCP. The in-page [admin WebMCP](./webmcp.md) tools reuse this package's read catalog and redaction through `@gogocash/admin-mcp/browser`.

Host: Cloudflare Worker (`packages/admin-mcp`) at `https://mcp-admin-preview.gogocash.co/mcp`. Canonical API stays on Railway. The Worker is the MCP OAuth server and an OAuth client of Access-for-SaaS. It never holds `JWT_ADMIN_SECRET`. MCP tokens can only hit handlers decorated `@AdminMcpRead()` / `@AdminMcpWrite()`.

`workers_dev` is off. Do not publish this Worker on `*.workers.dev`.

## Auth

1. MCP client OAuth against this Worker (`/authorize`, `/token`, `/register`). Claude and ChatGPT callbacks are the only hosted web redirects registration accepts.
2. Worker redirects to Cloudflare Access for SaaS (allowlisted operator emails), then shows a consent screen naming the app and the address that gets access; only Allow from the same browser issues a code.
3. Worker verifies the Access JWT (RS256, iss, aud, exp/nbf) at login **and on every `POST /mcp`**. OAuth props are not trusted without that verify. A 60s Railway-token cache is used only after a live Access verify.
4. Worker posts the Access JWT to Railway `POST /admin/session/mcp/exchange`. Railway JWKS is the live minting gate.
5. API mints a 15-minute `session_channel: mcp` access token only if that email exists on `UserAdmin`.
6. Subsequent `/admin/*` and `/offer/admin` calls use that Bearer. RBAC and `recordAdminRead` still apply.

Local stdio is not the hosted server. It requires `GOGOCASH_ACCESS_JWT` (Cloudflare Access JWT) and exchanges the same way. A web/native `GOGOCASH_ADMIN_JWT` is refused unless it is already `typ=admin_access` and `session_channel=mcp`.

Kill switches: `ADMIN_MCP_SESSION_ENABLED` + `ADMIN_MCP_SESSION_GENERATION` (404 when off). Writes also need `ADMIN_MCP_WRITES_ENABLED` and `@AdminMcpWrite()` on the handler.

Cloudflare Access secrets, DNS, and `wrangler deploy` stay founder-owned. Do not put Access secrets or `JWT_ADMIN_SECRET` in git or chat.

## Tools

Reads: whoami, offers, users (redacted), conversions, withdrawals (view), missing orders, banners, quests, markets, fee-rate GET, activity, dashboard numbers (#5708: `get_dashboard_numbers`, one window and market of the Platform dashboard's members, conversions and withdrawal queue, held to your markets and access-logged; see [WebMCP](./webmcp.md#dashboard-numbers-5708-s18-slice-1)), withdrawal detail (#5708: `get_withdrawal_detail`, one parent request by id, money cut to 2 decimals in every currency, account number, name, phone, email, national id, address, slip and token left out, held to your markets and access-logged; see [WebMCP](./webmcp.md#withdrawal-detail-5708-s18-slice-2)), member summary (#5708: `get_member_summary`, one member by id, money cut to 2 decimals, name, email, phone, national id, address, bank, account, wallet and token left out, held to your markets — a member outside them is 404, the same as missing — and access-logged; see [WebMCP](./webmcp.md#member-summary-5708-s18-slice-3)), activity filters (#5708: `list_activity` takes the Platform activity page's search, action, actor, record and date filters, reads stay out unless `include_reads` is true, and an unknown key is refused before the API; see [WebMCP](./webmcp.md#activity-filters-5708-s18-slice-4)).

Each read's description (`tool-schemas.ts`, #5706 S16) names its result shape, units, page size and country scope: money is reported cut, never rounded, to 2 decimals with its currency (USD and the dollar tokens on the withdrawal list at 6; the withdrawal detail cuts every amount to 2), and a day is a Bangkok calendar day. Lists that the API already filters take `status` (a closed set per list: offers, conversions, withdrawals, missing orders) and `market` (two letters, upper-cased: offers, users, conversions, withdrawals, banners); any other value is refused before the API is called. Activity is not one of those lists: its filters are `search`, `action`, `actor_id`, `entity_id`, `from`, `to` and `include_reads`. Each list asks for the page size its description names.

Agent budget (#5706 L1, review r1 L2): on the routes behind these reads, a `session_channel: mcp` request spends its admin's agent budget in the API's `WebMcpBudgetGuard`: 22 calls a minute per route, shared with that admin's in-page [WebMCP](./webmcp.md) agent and held across replicas. The channel comes from the signed token, so the Worker sends no header for it. Call 23 gets 429 `RATE_LIMITED`, bucket `webmcp-admin`, with `Retry-After`, and the tool reports `API 429`. These reads still carry no `via` in the read log, because only the in-page client's `x-admin-agent: webmcp` sets it.

Writes (flag + confirm): tracking-link patch, country membership, offer approve/reject, top-brands. Never fee, withdraw approve, wallet credit, IAM, markets close.

Route catalog: `admin_catalog`, `admin_read` and `admin_write` reach every admin page's API route listed in `packages/admin-mcp/src/route-catalog.ts`. The API serves an MCP-channel request on a catalog route without a per-handler decorator: kind `read` always (RBAC, market scope and the read log still apply), kind `write` with `ADMIN_MCP_WRITES_ENABLED`. Kinds `money`, `access` and `outreach` go through the sensitive-action gate (`apps/api/src/admin/payout-mcp-gate/`), even when the handler carries `@AdminMcpWrite()`: the action's own `ADMIN_MCP_ACTION_<ACTION>` switch, a platform-attested preview or staging deployment, an `x-admin-mcp-approval` token the Worker signs only after the admin pressed Approve on its approval page behind Access, single use, and an amount cap where the body carries one. All off by default; see packages/admin-mcp/README.md. Catalog reads drop contact, identity, banking, device and credential fields before the model sees them. The API's copy (`apps/api/src/admin/admin-mcp-route-catalog.ts`) must match the Worker's; its spec compares them.

## Related

[mock-mode](./mock-mode.md), [kill-switches](../delivery/kill-switches.md), [admin-session-origin](../delivery/admin-session-origin.md).
