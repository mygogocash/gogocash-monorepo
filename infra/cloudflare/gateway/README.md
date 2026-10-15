# gogocash-gateway (pass-through stage)

The first backend piece of the Cloudflare migration ([approved program P2/W0](../../../docs/migration/approved-program.md#p2), Route A). The gateway sits on the API hostnames and forwards every request to the NestJS origin. Later stages route individual operations to Workers and add brake-only kill switches (ControlPlaneDO). This stage does neither.

| File | Role |
| --- | --- |
| `gateway.mjs` | The pass-through logic, op matching (`packages/api-contract`) and `/__gateway/proof`. |
| `brakes.mjs` | The edge brakes: route sets, Nest's messages and envelope, cached state reads. |
| `maintenance.mjs` | The W1 write-freeze brake: Nest's MAINTENANCE 503 for the writes Nest refuses under maintenance, and the op → brake map (`FREEZE_OPS`). |
| `control-plane.mjs` | `/__control/brakes`: reads or changes the brakes after verifying the Access token. |
| `control-plane-do.mjs` | `ControlPlaneDO`, the one store of the brake state. |
| `access-jwt.mjs` | Cloudflare Access token verification (RS256, WebCrypto, no dependency). |
| `worker.mjs` | The Worker entry. It exports only handlers: the default fetch handler, the `AdminUpstream` entrypoint and `ControlPlaneDO`. The Workers runtime treats every named export of the main module as an entrypoint and will not start on a plain value. |
| `wrangler.preview.jsonc` | The preview Worker: no route, `workers_dev` and `preview_urls` off, logs off, the `CONTROL_PLANE` Durable Object. |
| `worker.test.mjs`, `brakes.test.mjs`, `maintenance.test.mjs` | Node tests (run by `npm run test:delivery-scripts`). |

## What it changes on the way to the origin

- **Client IP:** it drops every client-supplied identity header (`x-real-ip`, `x-forwarded-for`, `forwarded`, `true-client-ip` and similar). It then pins `x-real-ip` and `x-forwarded-for` to Cloudflare's `cf-connecting-ip`.
- **Edge proof:** it drops any inbound `CF_EDGE_HEADER` (default `x-edge-auth`) and re-injects it from the `CF_EDGE_SECRET` Worker secret. With no secret, nothing is injected and the origin treats the request as unverified, which fails closed.
- **Origin:** the target host is always the origin, never something the request picks. The path is copied with the URL `pathname` setter rather than resolved against `ORIGIN_BASE`, because resolving `//other.example/x` as a reference yields `https://other.example/x`. Cloudflare does not merge the slashes first. On 2026-10-10 that turned the preview route into an open proxy, and the route was rolled back until this fix was deployed. A second check refuses any target whose origin is not the expected one.
- **Everything else:** the method, path, query, other headers and body pass through as they are. Signed webhooks and postbacks arrive byte-identical. Redirects are returned, not followed, and there are no retries. The origin's response comes back unchanged.

`GET /__gateway/proof` answers from the gateway itself with `{service, stage, revision, edgeSecretConfigured}`. The pre-deploy verify step can then check the gateway alongside the Nest SHA, as the program's P2 calls for.

## Edge brakes (program P2/W0)

Brake-only kill switches for the money and MiniPay routes, and the W1 write freeze. An engaged brake refuses requests; it can never open anything Nest has closed, and Nest's own switches stay in force. (`force_nest` is not a refusal: it is a routing override, and its effect comes with owner routing.)

**What a brake binds:** traffic through this gateway, meaning the public API host and the admin's `AdminUpstream` binding. A caller that reaches the origin another way is braked by Nest's env switches only. The Railway admin calls the API over Railway's private network, and a direct call to the origin skips the edge too. **In an incident, engage the edge brake and Nest's env switch together.**

| Brake | Routes, in Nest's check order | Message (Nest's own) |
| --- | --- | --- |
| `withdrawals` (master) | Both sets below | Each route's own message |
| `withdrawal_requests` | `POST /withdraw`, `POST /withdraw/request-manual`, `POST /withdraw/bank-transfer` | "Withdrawal requests are temporarily paused…" |
| `withdrawal_settlements` | `POST /withdraw/signature`, `POST /withdraw` (after requests), `PATCH /withdraw/{id}/mark-paid`, `PATCH /withdraw/{id}/approve`, `PATCH /admin/update-request-withdraw` (every status change; see below) | "Withdrawal settlement is temporarily paused…" |
| `minipay` | `GET /auth/siwe-nonce`, `POST /auth/minipay-siwe`, `POST /auth/identities/minipay/link`, `POST /withdraw/request-manual` (before requests) | "MiniPay is not available on this environment." |
| `w1_freeze` | Every write in W1 (`waves.json`): the 17 non-GET ops that Nest refuses under maintenance, which `maintenance.mjs` derives from the route manifest. It holds them whoever owns the op | Nest's MAINTENANCE 503 (see below) |
| `force_nest` | None yet. A routing override that sends Worker-owned ops to Nest. It never refuses a request | None |

- **Matching:** each request is resolved to its op with the API's own Express rules, so `/Withdraw/` is braked exactly where Nest would route it. Ordinary traffic never reads the brake state; only the braked ops and the frozen writes do.
- **Response:** 503 with the `SanitisedExceptionFilter` envelope `{statusCode, message, timestamp, path}`. The path is the forwarded URL with query values redacted, as the API does. It carries `Cache-Control: no-store`, and CORS for the origins in the `BRAKE_CORS_ORIGINS` var (comma-separated; set it to the API's allowlist so the app can read the message).
- **Freeze (`w1_freeze`):** the body is Nest's MaintenanceGuard envelope, `{statusCode, message, code: "MAINTENANCE", retry_after_seconds: 300, timestamp, path}`, with `Retry-After: 300` and the same headers as above. The body is never read. A HEAD gets no body. Reads and OPTIONS preflights are forwarded, and so is any path the matcher does not resolve to a frozen op. The freeze applies on both entry paths, so admin-mcp's calls are held too.
- **Difference from Nest:** Nest throws these 503s inside the service, after auth and validation. The edge answers first, so a request with no token or a bad body gets the 503 where Nest would answer 401, 428 or 400.
- **Admin status route, stricter than Nest:** Nest brakes only a move to approved or paid. The status is in a multipart or urlencoded body, and the edge cannot parse that exactly as busboy and qs do: charsets, duplicate names and bracket keys all diverged in the security review. So under a settlement brake the gateway holds every status change on this route, reject and return included, and never reads the body.
- **State:** `ControlPlaneDO` (SQLite-backed). Each isolate caches it for 5 s, so a change shows everywhere within 5 s.
  - A read gives up after 1 s. If the Durable Object cannot be read, the last state the isolate saw is kept for another 5 s. With none, the gateway forwards and Nest's switches remain the brake. That failure is remembered for the same 5 s window, so a hanging control plane costs one timed-out read per window rather than one per request. The cost: after such a failure the gateway forwards for up to 5 s, even if the Durable Object recovers sooner.
  - Only a literal `true` engages a brake. A missing or unreadable key releases that brake alone, so a brake added later never releases the engaged ones.
- **Drift:** the proof reports `brakes: "degraded"` if a braked op disappears from the route manifest. The tests read Nest's messages from `withdraw-gate.ts` and `minipay-gate.ts`, and compare the URL sanitiser with the API's on a corpus. The sanitiser is edge-kit's (`packages/edge-kit/src/redact.ts`), imported by `brakes.mjs`, and CI runs the tests when those files, edge-kit or the manifest change.
- **Path rewriting (checked live, 2026-10-10):** nothing between the gateway and Express rewrites the path. `POST //withdraw`, `/withdraw%2Fbank-transfer` and `/withdraw//` reach Nest as sent and get its 404. `/Withdraw/` is routed to the handler, exactly as the matcher predicts.
  - Stored data: the four booleans, plus the last change (time, the staff email from the Access token, the change). Each change overwrites the previous one.

### Engaging and releasing (the brake drill)

`/__control/brakes` exists only when `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the Access application's audience tag) are set at upload. The Worker verifies `Cf-Access-Jwt-Assertion` itself: the RS256 signature against the team's keys, the audience, the issuer and expiry.
- **Path variants:** any path that starts with `/__control` once every valid escape is decoded (`/%5F_control`, `/%255F_control`, `//__control`, upper case, a trailing `%ZZ`) meets the same check. None ever reaches the origin.
- **Keys:** cached for 10 minutes. An unknown `kid` triggers at most one refetch a minute, and a failed fetch keeps the keys already held.
- **Writes:** need `Content-Type: application/json` (so a cross-site write must pass a preflight, which is never granted), and are refused when the browser reports any `Sec-Fetch-Site` other than `same-origin` or `none`. Failures answer `{"error":"unauthorized"}` with no reason.

1. The founder adds a Cloudflare Access application for the API host's `/__control/*` path (staff only), and uploads the gateway with the two vars.
2. Signed in through Access: `GET /__control/brakes` shows the state. `POST /__control/brakes` with `{"withdrawals": true}` engages the master brake. The body is a partial change of the four booleans.
3. The drill passes when `POST /withdraw` answers the 503 within 10 s (P2 exit). Also check that `POST //withdraw` still gets Nest's 404, so nothing rewrites the path. Then release with `{"withdrawals": false}`.

Local proof (2026-10-10, workerd, a throwaway entry that wrote to the Durable Object directly): engaged, the 503 with Nest's message appeared after 5 s. Released, the origin answered again after 5 s. `/__control` was 404 without the Access vars and 401 without a token, including for `/%5F_control` and `//__control`.

## Open item before the gateway carries traffic: the client IP the API trusts

`apps/api/src/auth/rate-limit.guard.ts` takes `cf-connecting-ip` first, then the first `x-forwarded-for` entry, and trusts it when the edge proof matches.

Under local `wrangler dev` (2026-10-09), the gateway's subrequest reached the origin **without** `cf-connecting-ip`. The guard therefore used the gateway-pinned `x-forwarded-for`, which is the client IP, with no API change. Cloudflare's edge may behave differently: it can drop the header or set it to the Worker's own address. The program's P0 gateway spike measures this on a throwaway host.

- **If the edge drops `cf-connecting-ip` or keeps the client's,** nothing changes in the API.
- **If it sets the Worker's address,** the API must prefer the gateway-pinned value. That change goes behind a switch that is off by default (program P1: Nest changes inert by default) and is turned on only once the gateway is on the hostname. Until then a client can send its own forwarding headers through the Transform-Rule-only path. The change touches rate limiting, so it needs its own security review.

## The admin's upstream (preview D2 phase 2)

`worker.mjs` also exports `AdminUpstream`, a `WorkerEntrypoint`. Only a Worker bound with `entrypoint: "AdminUpstream"` (the admin Worker) can call `forward(request, clientIp)`; public traffic on the route reaches only the default handler. The caller chooses the IP, so any Worker in the account that binds this entrypoint could pick one: bind it from the admin Worker only. `forward` keeps the target on `ORIGIN_BASE`'s origin and strips `cookie`, `cf-*` and `x-middleware-*` itself.

`forwardForAdmin` (`gateway.mjs`):

- forwards to `ORIGIN_BASE`, refusing (503) without it
- requires one literal client IP and refuses without it, so it never sends the Worker's own address
- pins that IP into `x-real-ip` and `x-forwarded-for`
- drops forged client-IP and edge headers, and injects the edge secret when one is set

## Run it locally

```bash
node_modules/.bin/wrangler dev --config infra/cloudflare/gateway/wrangler.preview.jsonc --ip 127.0.0.1 --port 8795 \
  --var ORIGIN_BASE:http://127.0.0.1:18991 --var DEPLOY_REVISION:local
```

Run it from the repository root: `infra/cloudflare` has its own package.json and no node_modules, so `npx wrangler` there would fetch an unpinned wrangler.

`ORIGIN_BASE` points the gateway at a test origin; on a real route the origin is the same hostname.

### Against the preview API (2026-10-10, read-only)

With `ORIGIN_BASE:https://api-preview.gogocash.co`, each check compared the gateway's response with a direct call:

- **`GET /health` and `GET /health/ready`:** byte-identical bodies and the same status.
- **`GET /app-chrome?market=TH` and `market=VN`:** identical after decompression.
- **CORS preflights:** the allowed origin (`https://preview.gogocash.co`) returned 204 with the same `Access-Control-Allow-Origin`; an unknown origin returned 404 both ways.

One difference is not the gateway's. A client that sends no `Accept-Encoding` gets `Content-Encoding: gzip` through the Worker, but plain text direct. The Workers runtime always shows the Worker `Accept-Encoding: br, gzip`, whatever the client sent, and encodes the response for the client itself. The gateway cannot see or pin the client's choice. HTTP allows gzip here, since no header means any coding is acceptable. Simple callers that read the body without decompressing would still break: uptime checks, or webhook senders that log the reply. The spike checks this on Cloudflare's edge.

## Preview deploy (live since 2026-10-10)

- **Upload:** from the founder's Mac with their existing wrangler login (no CI token; see the W-2 ledger entry), pinning `CLOUDFLARE_ACCOUNT_ID`, with `--var ORIGIN_BASE:<preview API origin> --var DEPLOY_REVISION:<main sha>`.
- **Route:** the preview API hostname is routed to the gateway (owner-approved). Exit: 7 days of 100% of preview API traffic with 0 gateway 5xx.
  - The clock restarted at 2026-10-10 02:34Z, after the open-proxy fix (#3433) was deployed.
- **Roll back** by deleting the route. Traffic returns to the origin within seconds.
- **Not yet:** `CF_EDGE_SECRET` (P1 tooling), the Access application for `/__control/*`, and the first upload with the `CONTROL_PLANE` Durable Object. The brake drill follows those.
