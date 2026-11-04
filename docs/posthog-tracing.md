# PostHog distributed tracing (OTLP)

PostHog Tracing (beta) accepts standard OpenTelemetry spans over OTLP/HTTP.
GoGoCash wires this on **gogocash-api only**, kill-switched and sampled.

## What ships

| Piece | Location |
|---|---|
| Config (fail-closed) | `apps/api/src/analytics/tracing.config.ts` |
| Provider + HTTP auto-instrumentation | `apps/api/src/analytics/tracing.ts` |
| Preload entry | `apps/api/src/analytics/tracing.bootstrap.ts` |
| Dev / prod start | `-r …/tracing.bootstrap` in `package.json` + Dockerfile `CMD` |

## Enable (preview first)

```bash
# Railway preview/staging — use that environment's POSTHOG_KEY (not prod 214303)
railway variables --set 'POSTHOG_TRACING_ENABLED=true' --service gogocash-api
railway variables --set 'POSTHOG_TRACING_SAMPLE_RATE=0.1' --service gogocash-api
```

Boot log should include: `[PostHogTracing] OTLP tracing enabled`

Then open PostHog → **App monitoring → Tracing** and hit a few API routes
(not `/health`). Root spans for HTTP requests should appear within a minute.

## Auth and endpoint

- Token: project `POSTHOG_KEY` (`phc_*`) as `Authorization: Bearer …`
- Endpoint: `${POSTHOG_HOST}/i/v1/traces` (full path — do not use base OTLP URL)
- Never use a personal API key (`phx_*`) for traces

## Cost / privacy guardrails

- Default **off** (`POSTHOG_TRACING_ENABLED` must be the literal `true`)
- Default sample rate **0.1** (raise only after cost check)
- Health/Swagger routes ignored
- Request headers/bodies are not copied onto spans
- Every query-string value is redacted before export (`url.full`, `url.query`,
  `http.target`, `http.url`; parameter names kept), by
  `QueryRedactingSpanProcessor` in `apps/api/src/analytics/tracing-query-redaction.ts`.
  Postback shared secrets (`?token=`) and the Messenger `hub.verify_token`
  arrive this way. Attribute keys are not filtered by name.
- Mongo remains authoritative for money; traces are diagnostic only

## Disable / rollback

```bash
railway variables --set 'POSTHOG_TRACING_ENABLED=false' --service gogocash-api
# or
railway variables --set 'POSTHOG_TRACING_SAMPLE_RATE=0' --service gogocash-api
```

No financial behavior depends on tracing availability.

## Related

API OTLP **logs** share the same preload entry and project token — see
[`docs/posthog-logs.md`](./posthog-logs.md).

## Out of scope

- Customer app / admin browser tracing
- Native mobile OTLP
- PostHog AI Observability (`/i/v0/ai/otel`) — still held (no production LLM traffic)
