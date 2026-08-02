# PostHog Logs (OTLP)

PostHog Logs accepts structured OpenTelemetry log records. GoGoCash wires this
on **gogocash-api** (kill-switched Nest dual-write) and optionally on **customer
web** (`posthog.logger` identity — no console autocapture).

## What ships

| Piece | Location |
|---|---|
| Config (fail-closed) | `apps/api/src/analytics/logging.config.ts` |
| OTLP provider + emit | `apps/api/src/analytics/logging.ts` |
| Nest Logger dual-write | `apps/api/src/analytics/logging.nest-logger.ts` |
| Preload entry | `apps/api/src/analytics/tracing.bootstrap.ts` (starts logs alongside tracing) |
| Nest registration | `apps/api/src/main.ts` via `resolveNestLoggerForPostHog()` |
| Railway start | `apps/api/railway.json` `startCommand` **must** `-r …/tracing.bootstrap.js` (overrides Dockerfile `CMD`) |
| Web SDK identity | `apps/app/src/analytics/createPostHogClient.web.ts` `logs: {…}` |

## Enable API logs (preview first)

```bash
# Railway preview/staging — use that environment's POSTHOG_KEY (not prod 214303)
railway variables --set 'POSTHOG_LOGS_ENABLED=true' --service gogocash-api
# optional — also export Nest debug/verbose (default off)
# railway variables --set 'POSTHOG_LOGS_INCLUDE_DEBUG=true' --service gogocash-api
```

Boot log should include: `[PostHogLogs] OTLP logs enabled`

Then open PostHog → **Logs** and hit a few API routes (not `/health`). Nest
`log` / `warn` / `error` lines should appear within a minute.

## Auth and endpoint

- Token: project `POSTHOG_KEY` (`phc_*`) as `Authorization: Bearer …`
- Endpoint: `${POSTHOG_HOST}/i/v1/logs` (full path — do not use base OTLP URL)
- Never use a personal API key (`phx_*`) for logs

## Customer web

When `product_analytics` consent is granted, web init sets:

```ts
logs: {
  serviceName: "gogocash-app",
  environment: EXPO_PUBLIC_APP_ENV || "unknown",
  captureConsoleLogs: false,
}
```

That enables structured `posthog.logger` / `captureLog` without scraping
`console.*` (PII / token blast radius). Native does not enable this config.

## Cost / privacy guardrails

- API default **off** (`POSTHOG_LOGS_ENABLED` must be the literal `true`)
- Nest `debug` / `verbose` skipped unless `POSTHOG_LOGS_INCLUDE_DEBUG=true`
- Attribute keys matching auth/cookie/token/email/phone patterns are scrubbed
- Mongo remains authoritative for money; logs are diagnostic only
- Web: **no** `captureConsoleLogs`

## Disable / rollback

```bash
railway variables --set 'POSTHOG_LOGS_ENABLED=false' --service gogocash-api
```

No financial behavior depends on logs availability. Web rollback: remove or
narrow the `logs` block in `createPostHogClient.web.ts` (OTA-capable).

## Out of scope

- Admin browser OTLP logs exporter
- Native mobile OTLP / console log capture
- PostHog AI Observability (`/i/v0/ai/otel`) — still held
