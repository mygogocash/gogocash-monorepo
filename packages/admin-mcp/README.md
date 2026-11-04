# @gogocash/admin-mcp

Operator MCP for the GoGoCash admin panel.

- **Remote host:** Cloudflare Worker at `https://mcp-admin-preview.gogocash.co/mcp`
- **Local stdio:** `GOGOCASH_ACCESS_JWT` (Cloudflare Access JWT) exchanged on Railway. A web/native `GOGOCASH_ADMIN_JWT` is refused.
- **Not** `@gogocash/gototrack-mcp` (customer cashback) and **not** catalog WebMCP

## Auth

Remote: Cloudflare Access JWT is verified on **every** `POST /mcp` (RS256, iss, aud, exp/nbf) before the 60s Railway session cache or `POST /admin/session/mcp/exchange`. Exchange mints a 15-minute `session_channel: mcp` admin access token. `JWT_ADMIN_SECRET` never lives on Cloudflare.

Kill switches on the API: `ADMIN_MCP_SESSION_ENABLED` + `ADMIN_MCP_SESSION_GENERATION`. Writes also need `ADMIN_MCP_WRITES_ENABLED` and `@AdminMcpWrite()` on the handler.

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

The client runs OAuth against this Worker (`/authorize`, `/token`, `/register`). Registration (`/register`) only accepts redirect URIs on loopback HTTP (Claude Code, MCP inspectors), a known native app scheme (`cursor://`, `vscode://`, `vscode-insiders://`) or an RFC 8252 reverse-DNS scheme (`com.example.app:`), or an approved hosted client (`https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`): there is no consent screen in front of Access, so any other web redirect could receive an operator's code (`src/client-registration.ts`). The Worker redirects to Cloudflare Access, stores the Access JWT in OAuth props, **re-verifies it on every tool call**, then exchanges it on Railway (cached 60s only after that verify).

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
