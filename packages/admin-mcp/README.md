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

The client runs OAuth against this Worker (`/authorize`, `/token`, `/register`). The Worker redirects to Cloudflare Access, stores the Access JWT in OAuth props, **re-verifies it on every tool call**, then exchanges it on Railway (cached 60s only after that verify).

Until Access secrets exist, `wrangler dev` still accepts `Authorization: Bearer <Access JWT>` on `POST /mcp` and Railway JWKS is the live gate.

### API calls go through the gateway

The preview API host runs the gateway Worker (`infra/cloudflare/gateway`). A Worker's plain `fetch` to a host in its own zone goes straight to the origin and skips the Worker routed there. If admin-mcp called the API that way, its calls would bypass the gateway and its edge brakes. So `wrangler.jsonc` binds the gateway as `API_GATEWAY`, and the session exchange and every tool call go through that binding.

- The MCP caller's `cf-connecting-ip` rides along (any forged value is replaced, and a list is dropped). The gateway pins it into `x-real-ip` and `x-forwarded-for`, so the API's rate limits see the caller, not this Worker.
- Without the binding (local `wrangler dev`, or stdio), the plain fetch is used as before.
- The binding takes effect on the next upload of this Worker. The gateway Worker must already exist in the account.

### Deploy preview

1. Zero Trust → Access → Applications → **SaaS** → **OIDC**.
   - Redirect URL: `https://mcp-admin-preview.gogocash.co/callback`
   - Policy: allowlisted operator emails only.
2. Upload and deploy (founder, Gate 2). **Blocked until the custom domain moves out of `wrangler.jsonc`**: [preview runbook §2](../../docs/cloudflare-migration/preview-runbook.md#2-how-preview-versions-are-uploaded) rule 3 allows no route in an uploaded config. Before the deploy below, record this Worker's dashboard telemetry (Workers Logs, Traces, Issues, Logpush and Tail Workers) in a ledger entry, as the runbook's telemetry step requires (Gate 2). Run from the repository root, on a `main` commit that passed the runbook's local verify checks, with the wrangler pinned in `infra/cloudflare/package.json` (never `npx wrangler@…`):

```bash
# The same login reaches another account, so pin the GoGoCash account id.
export CLOUDFLARE_ACCOUNT_ID=<GoGoCash account id>
SHA="$(git rev-parse HEAD)"
# Rotation only, and only on a Worker that already has a version: wrangler refuses
# otherwise, so a new Worker gets one upload first. Each prompt is hidden, and each
# call makes an undeployed version that the next upload carries.
node_modules/.bin/wrangler versions secret put ACCESS_CLIENT_ID --config packages/admin-mcp/wrangler.jsonc
node_modules/.bin/wrangler versions secret put ACCESS_CLIENT_SECRET --config packages/admin-mcp/wrangler.jsonc
node_modules/.bin/wrangler versions secret put ACCESS_TOKEN_URL --config packages/admin-mcp/wrangler.jsonc
node_modules/.bin/wrangler versions secret put ACCESS_AUTHORIZATION_URL --config packages/admin-mcp/wrangler.jsonc
node_modules/.bin/wrangler versions secret put ACCESS_JWKS_URL --config packages/admin-mcp/wrangler.jsonc
node_modules/.bin/wrangler versions upload --config packages/admin-mcp/wrangler.jsonc --tag "$SHA" --message "admin-mcp $SHA"
# Rollback reference: record what serves now.
node_modules/.bin/wrangler deployments status --name gogocash-admin-mcp
# Gate 2: this moves traffic.
node_modules/.bin/wrangler versions deploy <version-id>@100% --name gogocash-admin-mcp --yes
CLOUDFLARE_WORKER_NAME=gogocash-admin-mcp CLOUDFLARE_EXPECTED_SHA="$SHA" node scripts/cloudflare-deployment-identity.mjs
```

Telemetry: `observability`, `logpush` and streaming tail consumers apply only when `versions deploy` loads `--config` or through the dashboard, and `tail_consumers` also travel with the uploaded version (preview runbook §2).

3. Custom hostname is `mcp-admin-preview.gogocash.co` (`workers_dev = false`, no `*.workers.dev`). Uploads never apply it: Wrangler applies routes and custom domains only with `wrangler triggers deploy` or `wrangler deploy`, which this package no longer runs. Attach or re-attach the custom domain in the Cloudflare dashboard (founder, Gate 2).
4. Railway **preview** only: `ADMIN_MCP_SESSION_ENABLED=true` and a fresh `ADMIN_MCP_SESSION_GENERATION`. Leave `ADMIN_MCP_WRITES_ENABLED` unset until catalog writes are wanted.
5. Roll back only to a known-good version: `node scripts/cloudflare-rollback.mjs --worker gogocash-admin-mcp --version <id> --dry-run`, then without `--dry-run` from a checkout of `origin/main` (Gate 2).

Do not put Access secrets or `JWT_ADMIN_SECRET` in `wrangler.jsonc`.

## Development

```bash
npm run test -w @gogocash/admin-mcp
```
