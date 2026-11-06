---
type: Policy
title: Admin WebMCP
description: In-page read tools for a signed-in operator's browser agent — Admin MCP catalog and redaction, no writes, off unless NEXT_PUBLIC_ENABLE_WEBMCP is "1".
tags: [audience:internal, admin, webmcp]
timestamp: 2026-11-07T00:00:00Z
---

# Admin WebMCP

The admin panel can register read tools on `document.modelContext` (WebMCP,
W3C WebML CG draft) so the browser agent of a **signed-in operator** can look
things up. **Not** the remote [admin-mcp](./admin-mcp.md) server and **not**
customer [catalog WebMCP](../cashback/webmcp.md).

## What it offers

The [admin-mcp](./admin-mcp.md) read catalog, minus `ping`: whoami, offers,
users, conversions, withdrawals, missing orders, banners, quests, markets,
fee-rate GET, activity. Descriptions, input schemas, input limits and
**redaction** come from `@gogocash/admin-mcp/browser`, so both AI paths strip
the same fields (emails, phones, account numbers, remarks). Every tool is
`readOnlyHint` and `untrustedContentHint` (even whoami: operators can rename
themselves).

**No writes.** In the browser the call rides the operator's web session through
the BFF (`/api/backend/*`), so the API's MCP write gate
(`ADMIN_MCP_WRITES_ENABLED`, `@AdminMcpWrite()`) never applies, and WebMCP has
no confirmation primitive. Adding a write tool needs its own review.

## Who can use it

- Mounted inside `AuthGuard` in `src/app/(admin)/layout.tsx`. Sign-out or
  leaving the panel aborts one shared signal and the browser unregisters every
  tool.
- Only the tools the operator's API role may call are registered (#5706):
  `WEBMCP_TOOL_ROLE_FLOORS` in `src/lib/webmcp/toolRoleFloors.ts` holds each
  tool's API `@Roles(...)` floor, ranked by `meetsApiRoleFloor`. Every backing
  route is `@Roles('viewer')` today, so each built-in role gets all 12 tools
  and a custom role gets none (no backing route takes a permission instead).
  `toolRoleFloors.test.ts` reads the API controllers and pins every row; a
  tool with no row is never offered. When the session's role changes, the
  signal is aborted and the new role's tools register under a fresh one.
- The API still authorizes each call with the operator's role. A 401 or 403
  becomes a short tool error (`API 403`); the page is never redirected.
- The browser transport is GET-only and refuses `.`/`..` path segments: a
  web-session call never meets the API's MCP allowlist, so the catalog and
  transport are the only gates.
- Redacted data still leaves for whatever model the operator's browser agent
  uses. That is the reason for the flag below.

## Flag

`NEXT_PUBLIC_ENABLE_WEBMCP` is fail-closed and build-time: only the literal
`"1"` registers tools. It is a Dockerfile `ARG`, so set it as a Railway service
variable on `gogocash-admin-preview` and rebuild. Production stays unset until
a separate decision. The browser also needs WebMCP: Chrome's origin trial
(149+) or `chrome://flags/#enable-webmcp-testing`.

## Related

[admin-mcp](./admin-mcp.md), [catalog WebMCP](../cashback/webmcp.md),
[mock-mode](./mock-mode.md).
