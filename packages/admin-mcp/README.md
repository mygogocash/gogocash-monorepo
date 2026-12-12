# @gogocash/admin-mcp

Operator MCP for the GoGoCash admin panel.

- **Remote host:** Cloudflare Worker at `https://mcp-admin-preview.gogocash.co/mcp`
- **Local stdio:** `GOGOCASH_ACCESS_JWT` (Cloudflare Access JWT) exchanged on Railway. A web/native `GOGOCASH_ADMIN_JWT` is refused.
- **Not** `@gogocash/gototrack-mcp` (customer cashback) and **not** catalog WebMCP

## Auth

Remote: Cloudflare Access JWT is verified on **every** `POST /mcp` (RS256, iss, aud, exp/nbf) before the 60s Railway session cache or `POST /admin/session/mcp/exchange`. Exchange mints a 15-minute `session_channel: mcp` admin access token. `JWT_ADMIN_SECRET` never lives on Cloudflare.

Kill switches on the API: `ADMIN_MCP_SESSION_ENABLED` + `ADMIN_MCP_SESSION_GENERATION`. Writes also need `ADMIN_MCP_WRITES_ENABLED` and either `@AdminMcpWrite()` on the handler or a `write` row in the route catalog; catalog-only writes are refused unless the API is a platform-attested preview or staging deployment.

## Local stdio

```json
{
  "mcpServers": {
    "gogocash-admin": {
      "command": "node",
      "args": ["packages/admin-mcp/dist/stdio.js"],
      "env": {
        "GOGOCASH_API_URL": "https://api-preview.gogocash.co",
        "GOGOCASH_ACCESS_JWT": "<Cloudflare Access JWT>"
      }
    }
  }
}
```

Allowed API hosts are `api-preview.gogocash.co`, `api-staging.gogocash.co`, and loopback. Production (`api.gogocash.co`) requires `GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION=1`.

## Cloudflare remote MCP

The Worker is the MCP server. Railway stays the API. `JWT_ADMIN_SECRET` never goes on Cloudflare.

Cursor (after Access secrets are set):

```json
{
  "mcpServers": {
    "gogocash-admin": {
      "url": "https://mcp-admin-preview.gogocash.co/mcp"
    }
  }
}
```

The client runs OAuth against this Worker (`/authorize`, `/token`, `/register`). Registration (`/register`) only accepts redirect URIs on loopback HTTP (Claude Code, MCP inspectors), a known native app scheme (`cursor://`, `vscode://`, `vscode-insiders://`) or an RFC 8252 reverse-DNS scheme (`com.example.app:`), or an approved hosted client: Claude (`https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`) and ChatGPT (`https://chatgpt.com/connector_platform_oauth_redirect`, `https://chatgpt.com/connector/oauth/{id}`) (`src/client-registration.ts`). The Worker redirects to Cloudflare Access, then shows a **consent screen** (`src/consent.ts`): the app, the address that receives access and the operator's email, with Allow and Cancel. Only Allow, posted from the browser that finished the Access sign-in, issues a code. The Worker stores the Access JWT in OAuth props, **re-verifies it on every tool call**, then exchanges it on the API (cached 60s only after that verify).

### Connect from Claude

Settings → Connectors → Add custom connector → URL `https://mcp-admin-preview.gogocash.co/mcp`. Claude registers itself, sends you to Cloudflare Access, then to the consent screen. On a Team or Enterprise plan an owner adds the connector for the organization first.

### Connect from ChatGPT

Settings → Apps & Connectors → Advanced → Developer mode on → Create → URL `https://mcp-admin-preview.gogocash.co/mcp`, authentication OAuth. ChatGPT registers itself (dynamic client registration) and uses its per-connector callback, since this server does not advertise RFC 9207 issuer identification. Write tools need a ChatGPT plan whose developer mode allows write actions (Business, Enterprise or Edu at the time of writing); other plans get the read tools only.

### Tools

- Curated reads and writes: `admin_whoami`, `list_offers`, `list_withdrawals`, `get_withdrawal_detail`, … (see `src/tool-schemas.ts`).
- Route catalog (`src/route-catalog.ts`, 365 routes): `admin_catalog` finds the API route behind any admin page, `admin_read` calls a read route and removes personal data from the result (`src/scrub.ts`), `admin_write` calls a write route (writes switch, `confirm: true`, never against production).
- Money, admin-access and member-outreach routes (93 in the catalog) run only through `admin_action_prepare` → a person presses Approve → `admin_action_execute`, and only for actions switched on. See "Money, access and outreach actions" below.
- Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`), so Claude and ChatGPT ask the person before a write.

The API keeps its own copy of the catalog (`apps/api/src/admin/admin-mcp-route-catalog.ts`); its spec fails when the two differ.

Until Access secrets exist, `wrangler dev` still accepts `Authorization: Bearer <Access JWT>` on `POST /mcp` and Railway JWKS is the live gate.

### Deploy preview

1. Zero Trust → Access → Applications → **SaaS** → **OIDC**.
   - Redirect URL: `https://mcp-admin-preview.gogocash.co/callback`
   - Policy: allowlisted operator emails only.
2. From `packages/admin-mcp`:

```bash
npx wrangler@4 login
npm run worker:deploy -w @gogocash/admin-mcp
npx wrangler@4 secret put ACCESS_CLIENT_ID --config packages/admin-mcp/wrangler.jsonc
npx wrangler@4 secret put ACCESS_CLIENT_SECRET --config packages/admin-mcp/wrangler.jsonc
npx wrangler@4 secret put ACCESS_TOKEN_URL --config packages/admin-mcp/wrangler.jsonc
npx wrangler@4 secret put ACCESS_AUTHORIZATION_URL --config packages/admin-mcp/wrangler.jsonc
npx wrangler@4 secret put ACCESS_JWKS_URL --config packages/admin-mcp/wrangler.jsonc
```

3. Custom hostname is `mcp-admin-preview.gogocash.co` (`workers_dev = false`, no `*.workers.dev`).
4. Railway **preview** only: `ADMIN_MCP_SESSION_ENABLED=true` and a fresh `ADMIN_MCP_SESSION_GENERATION`. Leave `ADMIN_MCP_WRITES_ENABLED` unset until catalog writes are wanted.

Do not put Access secrets or `JWT_ADMIN_SECRET` in `wrangler.jsonc`.

## Development

```bash
npm run test -w @gogocash/admin-mcp
```

## Money, access and outreach actions

Everything here is off until switched on, one action at a time, on **both** the Worker and the API. Production is refused on both sides whatever the switches say.

How a call runs:

1. `admin_action_prepare` (route, path params, body): the Worker checks the action's switch, that the API is preview or staging, and the amount cap where there is one (withdrawals: the withdrawal's own `amount_total`). It stores the exact call for 10 minutes and returns an approval link.
2. The admin opens the link (`/approve/<id>`). Cloudflare Access signs them in again; only the admin whose session prepared the call may answer. The page shows the action, route, amounts and the exact body, with Approve and Reject, bound to that browser by a `__Host-` cookie (`src/approval-page.ts`).
3. `admin_action_execute` (approval id): the Worker signs `x-admin-mcp-approval` (HMAC-SHA256 over action, method, path, body hash, email, expiry, nonce) with `ADMIN_MCP_APPROVAL_SECRET` and calls the API once.
4. The API's gate (`apps/api/src/admin/payout-mcp-gate/`, founder-locked) re-checks the switch, the deployment (platform-attested preview or staging only), the token, single use, and the amount cap, logs `admin_mcp.sensitive_call`, and then the route's own RBAC, Accountant-only, two-person and market rules run as for a person in the panel.

A model cannot approve. Text injected into a tool result can at most prepare a call that a person then sees and rejects.

Each approval runs once: execute marks it used and reads its own claim back, every token for one approval carries the approval id as its nonce (the API refuses a second one in the same instance), and the call carries `Idempotency-Key: <approval id>` and `X-Expected-Admin-Id` (the admin who prepared it), which the wallet and reward routes check. KV has no compare-and-set, so two execute calls at the same instant on different API instances are stopped only by the route's own idempotency.

| Where | Setting | Meaning |
| --- | --- | --- |
| Worker var | `GOGOCASH_ADMIN_MCP_WRITES=1` | Writes at all (already exists) |
| Worker var | `GOGOCASH_ADMIN_MCP_ACTIONS=withdraw_approve,wallet_adjust` | Which actions the Worker offers |
| Worker var | `GOGOCASH_ADMIN_MCP_MAX_WITHDRAW_APPROVE=2000` | Cap for withdrawal approve (in the withdrawal's currency) |
| Worker var | `GOGOCASH_ADMIN_MCP_MAX_WITHDRAW_MARK_PAID=2000` | Cap for withdrawal mark-paid; each action has its own cap |
| Worker var | `GOGOCASH_ADMIN_MCP_MAX_<ACTION>` | Cap for `wallet_adjust`, `conversion_add`, `points_grant`, `rewards_give`, the same value as the API's |
| Worker secret | `ADMIN_MCP_APPROVAL_SECRET` | 32+ characters, same value as the API |
| API env | `ADMIN_MCP_WRITES_ENABLED=true` | Writes at all (already exists) |
| API env | `ADMIN_MCP_ACTION_<ACTION>=true` | One per action, e.g. `ADMIN_MCP_ACTION_WITHDRAW_APPROVE` |
| API env | `ADMIN_MCP_ACTION_MAX_<ACTION>` | Required cap for `wallet_adjust` (body `amount`), `conversion_add` (`sale_amount`), `points_grant` (`point_amount`; approving a stored grant stays closed), `rewards_give` (the total of `rows[].amount`; cancel and key release carry no amount) |
| API env | `ADMIN_MCP_APPROVAL_SECRET` | Same value as the Worker |

Action keys: run `admin_catalog` with `kind` money, access or outreach, or read `src/route-catalog.ts`.
