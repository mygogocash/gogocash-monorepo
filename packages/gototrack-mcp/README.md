# @gogocash/gototrack-mcp

MCP server exposing GoGoTrack agent tools for Cursor, Claude Desktop, and ChatGPT-style integrations.

## Tools

| Tool | Auth | Maps to |
| --- | --- | --- |
| `search_merchants` | Public | `GET /agent/v1/gototrack/merchants/search` |
| `match_merchant` | Customer JWT | `POST /agent/v1/gototrack/match-merchant` |
| `activate_cashback` | Customer JWT | `POST /agent/v1/gototrack/activate-cashback` |
| `get_timeline` | Customer JWT | `GET /agent/v1/gototrack/timeline` |

## Environment

| Variable | Required | Default |
| --- | --- | --- |
| `GOGOCASH_API_URL` | No | `https://api-staging.gogocash.co` |
| `GOGOTRACK_AUTH_TOKEN` | For auth tools | — |
| `GOGOCASH_OKF_RESOURCES` | No | unset — resources **disabled**. Set to `1` to expose `audience:public` OKF concepts. |
| `GOGOCASH_OKF_ROOT` | No | `knowledge` |
| `GOGOCASH_MCP_ANALYTICS_ENABLED` | No | unset — MCP Analytics **disabled**. Only the literal `1` enables it. |
| `POSTHOG_PROJECT_TOKEN` | When MCP Analytics is enabled | — project ingestion token only (`phc_…`), never a personal API key. |
| `POSTHOG_HOST` | No | `https://us.i.posthog.com` |

## Privacy-safe MCP Analytics

`@posthog/mcp` is pinned to an exact `0.x` beta version. When explicitly
enabled, GoGoTrack keeps only coarse tool/session metadata (tool name,
duration, error boolean/type, SDK/client/server versions, protocol, random
session id) plus the agent's stated intent (`$mcp_intent`, collected via the
injected `context` tool parameter for PostHog intent clustering). Its final
`beforeSend` allowlist removes tool parameters, tool responses, resource
names, error messages, and person properties. Exception sibling events are
disabled.

The runtime accepts only an ingestion project token. Keep PostHog personal API
keys in a local operator shell or the protected PostHog control-plane
environment; never put one in this MCP process or any Railway service.

## Resources

With `GOGOCASH_OKF_RESOURCES=1`, the server also serves OKF concepts from the
`knowledge/` tree as MCP resources at `okf:///<path>`.

**Only concepts tagged `audience:public` are ever listed.** The filter is
default-deny: an untagged concept is not exposed. This is enforced by an
integration test that builds a mixed public/internal/untagged tree and asserts
`resources/list` returns only the public entry.

Fallbacks: `EXPO_PUBLIC_API_URL`, `GOTOTRACK_AUTH_TOKEN`, `GOGOSENSE_AUTH_TOKEN`.

## Cursor / Claude Desktop config

```json
{
  "mcpServers": {
    "gogocash-gototrack": {
      "command": "node",
      "args": ["/absolute/path/to/gogocash-monorepo/packages/gototrack-mcp/dist/index.js"],
      "env": {
        "GOGOCASH_API_URL": "https://api-staging.gogocash.co",
        "GOGOTRACK_AUTH_TOKEN": "<customer-jwt>"
      }
    }
  }
}
```

## Development

```bash
npm run build -w @gogocash/gototrack-mcp
npm run test -w @gogocash/gototrack-mcp
```

## Demo flow

1. `search_merchants` `{ "query": "shopee" }`
2. `match_merchant` `{ "merchantHint": "Shopee", "platform": "web" }`
3. `activate_cashback` with ids from step 2
4. User opens returned `deeplink` before checkout
