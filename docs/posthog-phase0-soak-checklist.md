# Phase 0 soak gate (24h)

Use after deploying `feat/posthog-max-value` Phase 0 to preview, then production.
Stop and roll back capture independently if any stop-condition trips.
**Never** roll `SERVER_ANALYTICS_CONSENT_GATE` back to `shadow` in production.

## Preview (required before prod)

| Check | Receipt |
|---|---|
| Consent granted → expected event | |
| Declined / revoked / missing → zero PH (non-allowlist) | |
| Deny logs use verb `deny` | |
| Guest 24h: zero unauth `gototrack/settings` | |
| Zero new client-rate-limit warnings | |
| Outage sim ≤ 20 fail / 10 slow telemetry | |
| Oversized `/ingest` → 413; burst → 429 | |
| Exception canary → `$exception_list` / one issue | |
| Search events: no raw query text | |
| No client server-only money dual-emit | |
| Replay sample 0 — no new recordings | |

## Production (after preview green)

| Check | Receipt |
|---|---|
| Boot log `consent-gate mode=enforce` | |
| Same 24h checks as preview | |
| HogQL forbidden person props = 0 (after purge) | |

## Stop conditions

- Forbidden PII in events
- Ingestion warning storm
- Malformed exception payload
- Sensitive replay content
- Money-event duplication
- Settled Mongo↔PostHog drift > 1%
