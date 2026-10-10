# gogocash-gateway (pass-through stage)

The first backend piece of the Cloudflare migration ([approved program P2/W0](../../../docs/migration/approved-program.md#p2), Route A). The gateway sits on the API hostnames and forwards every request to the NestJS origin. Later stages route individual operations to Workers and add brake-only kill switches (ControlPlaneDO). This stage does neither.

| File | Role |
| --- | --- |
| `gateway.mjs` | The pass-through logic and `/__gateway/proof`. |
| `worker.mjs` | The Worker entry. It exports only handlers: the default fetch handler and the `AdminUpstream` entrypoint. The Workers runtime treats every named export of the main module as an entrypoint and will not start on a plain value. |
| `wrangler.preview.jsonc` | The preview Worker: no route, `workers_dev` and `preview_urls` off, logs off. |
| `worker.test.mjs` | Node tests (run by `npm run test:delivery-scripts`). |

## What it changes on the way to the origin

- **Client IP:** it drops every client-supplied identity header (`x-real-ip`, `x-forwarded-for`, `forwarded`, `true-client-ip` and similar). It then pins `x-real-ip` and `x-forwarded-for` to Cloudflare's `cf-connecting-ip`.
- **Edge proof:** it drops any inbound `CF_EDGE_HEADER` (default `x-edge-auth`) and re-injects it from the `CF_EDGE_SECRET` Worker secret. With no secret, nothing is injected and the origin treats the request as unverified, which fails closed.
- **Origin:** the target host is always the origin, never something the request picks. The path is copied with the URL `pathname` setter rather than resolved against `ORIGIN_BASE`, because resolving `//other.example/x` as a reference yields `https://other.example/x`. Cloudflare does not merge the slashes first. On 2026-10-10 that turned the preview route into an open proxy, and the route was rolled back until this fix was deployed. A second check refuses any target whose origin is not the expected one.
- **Everything else:** the method, path, query, other headers and body pass through as they are. Signed webhooks and postbacks arrive byte-identical. Redirects are returned, not followed, and there are no retries. The origin's response comes back unchanged.

`GET /__gateway/proof` answers from the gateway itself with `{service, stage, revision, edgeSecretConfigured}`. The pre-deploy verify step can then check the gateway alongside the Nest SHA, as the program's P2 calls for.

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
cd infra/cloudflare/gateway
npx wrangler dev --config wrangler.preview.jsonc --ip 127.0.0.1 --port 8795 \
  --var ORIGIN_BASE:http://127.0.0.1:18991 --var DEPLOY_REVISION:local
```

`ORIGIN_BASE` points the gateway at a test origin; on a real route the origin is the same hostname.

### Against the preview API (2026-10-10, read-only)

With `ORIGIN_BASE:https://api-preview.gogocash.co`, each check compared the gateway's response with a direct call:

- **`GET /health` and `GET /health/ready`:** byte-identical bodies and the same status.
- **`GET /app-chrome?market=TH` and `market=VN`:** identical after decompression.
- **CORS preflights:** the allowed origin (`https://preview.gogocash.co`) returned 204 with the same `Access-Control-Allow-Origin`; an unknown origin returned 404 both ways.

One difference is not the gateway's. A client that sends no `Accept-Encoding` gets `Content-Encoding: gzip` through the Worker, but plain text direct. The Workers runtime always shows the Worker `Accept-Encoding: br, gzip`, whatever the client sent, and encodes the response for the client itself. The gateway cannot see or pin the client's choice. HTTP allows gzip here, since no header means any coding is acceptable. Simple callers that read the body without decompressing would still break: uptime checks, or webhook senders that log the reply. The spike checks this on Cloudflare's edge.

## Preview deploy (not done; needs the owner)

1. **Gate.** The program's P0 hard gate allows no new Cloudflare credential until H0 step 3 (G2) passes. Then the P1 delivery tooling (Depot `workers-deploy`, `cloudflare-apply-secrets.sh` for `CF_EDGE_SECRET`) applies.
2. **Spike on a throwaway host** with `ORIGIN_BASE` set to the preview origin. Check the client IP, signed Stripe and RevenueCat webhooks, an Involve postback, a 10 MB multipart upload, a 25 s mint, `CF-Connecting-IP` on the admin BFF and admin-mcp paths, and the encoding a client gets when it sends no `Accept-Encoding` (see above). Gateway overhead must be p95 ≤ 10 ms.
3. **Route** the preview API hostname to the gateway (owner-approved). Exit: 7 days of 100% of preview API traffic with 0 gateway 5xx.
4. **Roll back** by deleting the route. Traffic returns to the origin within seconds.
