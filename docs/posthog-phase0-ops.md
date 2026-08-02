# PostHog Phase 0 — ops runbook

Code on `feat/posthog-max-value` enforces production consent-gate boot rules and
pauses client storm/privacy defects. Founder flips below after preview receipts.

## PH-0.1 — Consent enforce

1. Create a dedicated PostHog **preview** project (not production `214303`).
2. Wire Railway preview/staging `POSTHOG_KEY` / `POSTHOG_HOST` to that project.
3. Wire EAS preview `EXPO_PUBLIC_POSTHOG_KEY` / `EXPO_PUBLIC_POSTHOG_HOST` the same way.
4. On preview API set `SERVER_ANALYTICS_CONSENT_GATE=enforce` and soak:
   - Granted `product_analytics` → expected event arrives.
   - Declined / revoked / missing consent → **zero** PostHog events (except
     legitimate-interest allowlist).
   - Denials appear as structured `deny` logs (not `would_deny`).
5. Production Railway (only after preview receipt):

```bash
railway variables --set 'SERVER_ANALYTICS_CONSENT_GATE=enforce' --service gogocash-api
```

6. Confirm boot log: `PostHog analytics consent-gate mode=enforce`.
7. **Never** roll production back to `shadow` — production boot will throw.

## PH-0.2 — Ingest limits

App-web nginx `/ingest` is capped at `1m` with per-IP `limit_req`. After deploy,
confirm oversized bodies → 413 and abusive bursts → 429 while normal SDK batches pass.

## PH-0.4 — Person property purge

See [posthog-person-property-purge.md](./posthog-person-property-purge.md).
Do not mutate until HogQL counts are reviewed.

## Phase 0 soak checklist (24h)

- [ ] Zero unauthenticated `gototrack/settings` requests (guest soak).
- [ ] Zero new PostHog client-rate-limit warnings.
- [ ] Simulated API outage stays under session telemetry budgets.
- [ ] Production replay sample remains 0 (no new recordings while paused).
- [ ] No client dual-emit of server-only money events in live traffic.
- [ ] Search events carry only bounded metadata (no raw query text).
