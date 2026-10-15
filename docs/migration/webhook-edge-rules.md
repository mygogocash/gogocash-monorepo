# P1 step 6: exact-path webhook edge rules

Generated from [inbound-manifest.json](./inbound-manifest.json) by `scripts/migration/webhook-edge-rules.mjs`. Only section 6 is generated. The rest is hand-written, and the founder reviews it like any other migration doc.

## 1. Status and scope

- Status: a draft. Nothing here has been applied to a Cloudflare zone.
- Applying a rule is a Gate 2 step for the founder. Agents never call Cloudflare, and this repository holds no code that does.
- The rule skips the Cloudflare checks that would challenge a provider's callback, for the exact webhook paths only. It does not weaken Nest. Every webhook still needs its own token, signature or verification.
- Hosts: `api-preview.gogocash.co` first, then `api.gogocash.co` (F-WAF-2).
- Bot Fight Mode on the Free plan is zone-wide, and a skip rule cannot exempt from it (F-WAF-3). Turning it off also changes the production hosts.

## 2. Founder decisions

These are flagged for the founder. Nothing in this doc decides them.

- **F-WAF-1 (Gate 1). What the skip rule skips.** Recommended: all remaining custom rules, rate-limiting rules, managed rules, Browser Integrity Check, Security Level and User Agent Blocking, plus Super Bot Fight Mode only if the plan has it. Emergency block rules go above the skip rule.
- **F-WAF-2 (Gate 1). Hosts.** `api-preview` and `api`. Should `api-beta` or `api-staging` be added?
- **F-WAF-3 (Gates 1 and 2). Bot Fight Mode.** On the Free plan, Bot Fight Mode is a zone-wide toggle that skip rules cannot bypass. The current plan is unverified, and the P0 zone snapshot is not in the repo. The alternative is Pro with a Super Bot Fight Mode skip, which is a recurring cost.
- **F-WAF-4 (Gate 2). Rollout.** One rule: Step 1, then Step 2 on the same rule (section 3). Probe on preview only, after the callback path check (section 4).

## 3. Applying the rules (Gate 2)

One zone rule, placed first in the custom rules list, carries the skip. The same rule moves through two expressions.

1. **Step 1: Preview.** Create the rule with the Step 1 expression from section 6, then verify preview (section 4). Record the expression sha256 and the rule id in the ledger.
2. **Step 2: Both lanes.** Edit that same rule to the Step 2 expression. Do not create a second rule. Verify, then record the new sha256 and the same rule id.
3. **Rollback.** Edit the rule back to the Step 1 expression, or disable the rule. Record the rollback the same way.

At each step the ledger records the expression sha256 and the rule id.

## 4. Verifying

1. **Callback URL path check (founder, before relying on the skip).** For each provider, confirm that the callback URL path in the provider's dashboard equals the manifest path exactly, character for character, with no trailing slash and the same case. Nest routes the variants (case-insensitive, with one optional trailing slash), but the `eq` skip does not cover them, so a mismatch means the skip misses real traffic.
2. **Unsigned probes, on preview only.** An origin answer carries `X-GoGoCash-Deployment-Revision` and has no `cf-mitigated` header. A response without the revision header came from the edge, not from Nest.
3. **Production.** Use the provider dashboards and Cloudflare Security Events. Send no synthetic requests to production.

## 5. Regenerating

- `node scripts/migration/webhook-edge-rules.mjs --check` exits 1 when section 6 is stale. The drift test in `scripts/migration/test/webhook-edge-rules.test.mjs` runs in `npm run test:migration-scripts`.
- After a manifest change, run `node scripts/migration/webhook-edge-rules.mjs --write`, review the block, and commit it with the manifest.
- A change to a route's method, path, provider or auth stales the block, and that is intended: the dashboard rule must follow the manifest. A change to classification, guards, raw_body, writes, strategy, preconditions or unverified does not, because those fields never reach the rule.

## 6. Generated rules

<!-- BEGIN GENERATED: webhook-edge-rules (node scripts/migration/webhook-edge-rules.mjs --write) -->
inbound-manifest.json routing projection sha256 f2cc5b816da20bb054340fca30f54708fa96f8698a3a8d1333160a06151bc373: 15 routes on 11 paths

### Step 1: Preview

Hosts: `api-preview.gogocash.co`.

Expression: 1084 characters, sha256 `7f39f01cf2a9d17dc85fb81f8ccfd99d3920759c4f8ae338094358726b996e61`.

```text
(http.host in {"api-preview.gogocash.co"} and ((http.request.uri.path eq "/accesstrade/postback" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/ads/rewarded/ssv" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/commerce/payments/stripe/webhook" and http.request.method in {"POST"}) or (http.request.uri.path eq "/customer-billing/webhooks/revenuecat" and http.request.method in {"POST"}) or (http.request.uri.path eq "/involve/postback" and http.request.method in {"GET"}) or (http.request.uri.path eq "/optimise/postback" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/partner/v1/events" and http.request.method in {"POST"}) or (http.request.uri.path eq "/spend/bank-link/callbacks" and http.request.method in {"POST"}) or (http.request.uri.path eq "/v1/partner/events" and http.request.method in {"POST"}) or (http.request.uri.path eq "/webhooks/facebook-messenger" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/webhooks/line-messaging" and http.request.method in {"POST"})))
```

### Step 2: Both lanes

Hosts: `api-preview.gogocash.co`, `api.gogocash.co`.

Expression: 1102 characters, sha256 `cd242f496deb71fee64dee8cd64d17b55b37558cc6e51ce6fb1e5397a4ec9c04`.

```text
(http.host in {"api-preview.gogocash.co" "api.gogocash.co"} and ((http.request.uri.path eq "/accesstrade/postback" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/ads/rewarded/ssv" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/commerce/payments/stripe/webhook" and http.request.method in {"POST"}) or (http.request.uri.path eq "/customer-billing/webhooks/revenuecat" and http.request.method in {"POST"}) or (http.request.uri.path eq "/involve/postback" and http.request.method in {"GET"}) or (http.request.uri.path eq "/optimise/postback" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/partner/v1/events" and http.request.method in {"POST"}) or (http.request.uri.path eq "/spend/bank-link/callbacks" and http.request.method in {"POST"}) or (http.request.uri.path eq "/v1/partner/events" and http.request.method in {"POST"}) or (http.request.uri.path eq "/webhooks/facebook-messenger" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/webhooks/line-messaging" and http.request.method in {"POST"})))
```

### Hosts and paths Bot Fight Mode must never challenge

| Lane | Host | Method | Path | Provider | Auth |
| --- | --- | --- | --- | --- | --- |
| preview | api-preview.gogocash.co | GET | /accesstrade/postback | accesstrade | query-token guard |
| preview | api-preview.gogocash.co | POST | /accesstrade/postback | accesstrade | query-token guard |
| preview | api-preview.gogocash.co | GET | /ads/rewarded/ssv | admob-ssv | server-side verification signature, 15 min permit TTL |
| preview | api-preview.gogocash.co | POST | /ads/rewarded/ssv | admob-ssv | server-side verification signature, 15 min permit TTL |
| preview | api-preview.gogocash.co | POST | /commerce/payments/stripe/webhook | stripe | stripe-signature, 5 min tolerance |
| preview | api-preview.gogocash.co | POST | /customer-billing/webhooks/revenuecat | revenuecat | authorization header and signature, 300 s window |
| preview | api-preview.gogocash.co | GET | /involve/postback | involve | query-token guard |
| preview | api-preview.gogocash.co | GET | /optimise/postback | optimise | query-token guard |
| preview | api-preview.gogocash.co | POST | /optimise/postback | optimise | query-token guard |
| preview | api-preview.gogocash.co | POST | /partner/v1/events | partner-ingest | partner credential guard, 24 h replay window |
| preview | api-preview.gogocash.co | POST | /spend/bank-link/callbacks | saltedge | RSA signature |
| preview | api-preview.gogocash.co | POST | /v1/partner/events | sponsor-partner-events | bearer token and HMAC signature |
| preview | api-preview.gogocash.co | GET | /webhooks/facebook-messenger | facebook-messenger | verify token |
| preview | api-preview.gogocash.co | POST | /webhooks/facebook-messenger | facebook-messenger | x-hub-signature-256 |
| preview | api-preview.gogocash.co | POST | /webhooks/line-messaging | line | x-line-signature |
| both | api-preview.gogocash.co, api.gogocash.co | GET | /accesstrade/postback | accesstrade | query-token guard |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /accesstrade/postback | accesstrade | query-token guard |
| both | api-preview.gogocash.co, api.gogocash.co | GET | /ads/rewarded/ssv | admob-ssv | server-side verification signature, 15 min permit TTL |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /ads/rewarded/ssv | admob-ssv | server-side verification signature, 15 min permit TTL |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /commerce/payments/stripe/webhook | stripe | stripe-signature, 5 min tolerance |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /customer-billing/webhooks/revenuecat | revenuecat | authorization header and signature, 300 s window |
| both | api-preview.gogocash.co, api.gogocash.co | GET | /involve/postback | involve | query-token guard |
| both | api-preview.gogocash.co, api.gogocash.co | GET | /optimise/postback | optimise | query-token guard |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /optimise/postback | optimise | query-token guard |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /partner/v1/events | partner-ingest | partner credential guard, 24 h replay window |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /spend/bank-link/callbacks | saltedge | RSA signature |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /v1/partner/events | sponsor-partner-events | bearer token and HMAC signature |
| both | api-preview.gogocash.co, api.gogocash.co | GET | /webhooks/facebook-messenger | facebook-messenger | verify token |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /webhooks/facebook-messenger | facebook-messenger | x-hub-signature-256 |
| both | api-preview.gogocash.co, api.gogocash.co | POST | /webhooks/line-messaging | line | x-line-signature |
<!-- END GENERATED: webhook-edge-rules -->
