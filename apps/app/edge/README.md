# Customer web on Cloudflare Workers (migration track F)

The customer web is an Expo static export. On Railway, nginx serves it (`../nginx.conf.template`). This folder serves the same export from a Cloudflare Worker with Workers Static Assets, starting with the preview lane ([approved program, track F](../../../docs/migration/approved-program.md#f-frontend-track-parallel)).

| File | Role |
| --- | --- |
| `contract.mjs` | One description of every route and header: exact files, redirects, `/.well-known/`, immutable `/_expo/` and `/assets/`, the Firebase `/__/auth/` helper, the PostHog `/ingest/` proxies, source-map 404s, the document CSP and the beta-host 308. |
| `worker.mjs` | Serves `env.ASSETS` in nginx's matching order, using `contract.mjs`. |
| `wrangler.preview.jsonc` | The preview Worker. No route yet; `workers_dev` and `preview_urls` are off. |
| `probe.mjs` | A read-only contract probe for any origin: Railway nginx or the Worker. |

`src/__tests__/edge-contract-parity.test.ts` parses the nginx template and fails when it and the contract differ, including when nginx gains a location the contract does not know. While Railway still serves traffic, change both together. `edge-worker.test.ts` covers the Worker's behavior, `edge-config.test.ts` covers the preview config's guardrails, and `edge-probe.test.ts` runs the probe against the Worker and against broken responses.

## Run it locally

No Cloudflare account is needed; wrangler's local mode runs the same runtime.

```bash
EXPO_PUBLIC_API_URL=https://api-preview.gogocash.co EXPO_PUBLIC_APP_ENV=staging \
EXPO_PUBLIC_FRONTEND_URL=https://preview.gogocash.co \
EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=gogocash-7518f.firebaseapp.com \
npm run export:web -w @gogocash/mobile
cd apps/app/edge && npx wrangler dev --config wrangler.preview.jsonc --ip 127.0.0.1 --port 8790
```

The preview API allows only its known origins, so catalog calls from `localhost:8790` fail CORS. That is expected; the page itself must still load with no CSP violations or redirect loops.

## Contract probe

```bash
node apps/app/edge/probe.mjs https://<origin> [--json]
```

The probe sends only GET requests and never calls `/ingest`. It checks:

- each document route: the enforced CSP and the security headers
- each exact file: its type and cache policy, or a hard 404 that is not the SPA shell
- the AASA file's type
- the redirects
- the source-map 404s
- the immutable bundle
- the Firebase helper's frame-only CSP

It exits 1 on any failure. It covers track F's "contract probes" and "positive CSP probe per route".

Results on 2026-10-10:

- **Local Worker** (`wrangler dev`, port 8790): 63 / 63.
- **`https://preview.gogocash.co`** (Railway nginx behind the Cloudflare zone): 61 / 63.
  - The failures: `/robots.txt` and `/sw.js` reach clients with `Cache-Control: max-age=14400` (`cf-cache-status: REVALIDATED`) instead of nginx's `no-cache`.
  - The cause: a zone-level rule caches these two paths and rewrites the header. File type is not the reason: `/ads.txt`, `/llms.txt`, `/sitemap.xml` and `/site.webmanifest` reach clients as `no-cache` (`cf-cache-status: DYNAMIC`).
  - The impact: a browser can keep a stale service worker for up to 4 hours.
  - The fix is a zone setting. The Worker cannot change it, so the probe will show the same two failures on the Worker until the zone respects origin cache headers for these paths.

On Cloudflare's edge (2026-10-10), the Worker on a test host served the hosted preview export from `main`: 63 / 63. The zone rule that rewrites `/robots.txt` and `/sw.js` does not apply to Worker responses, so those two pass there.

## Differences from nginx

- Cloudflare serves `.js` files as `text/javascript`; nginx sends `application/javascript`. Both are valid JavaScript MIME types.
- The PostHog `/ingest/` limit uses the Workers rate-limit binding: 140 requests per 10 s per client IP, nginx's 10 r/s plus a burst of 40. Over the limit, both answer 503.
- Cloudflare compresses responses itself, so nginx's `gzip` block has no counterpart.

## Preview deploy (not done; needs the owner)

1. **Gate.** The program's P0 hard gate allows no new Cloudflare credential until H0 step 3 passes. That step is G2: GitHub Team, branch protection on `main`, `preview` and `production`, and the #2785 human actions. The deploy identity is a scoped token used by the Depot `workers-deploy` workflow (program P1), never a personal login.
2. **Build.** Export with the same `EXPO_PUBLIC_*` values as the `app-web-preview` target in `docker-bake.hcl`, so the Worker and the Railway image serve the same bundle.
3. **Upload without traffic.** The Depot `workers-deploy` workflow (target `app-web-preview`) runs `wrangler versions upload`. With no route, nothing changes for anyone.
4. **Test on a throwaway host.** Attach a test-only custom domain, then run `probe.mjs` against it (contract and per-route CSP), `scripts/verify-firebase-oauth-redirects.mjs`, a manual Google sign-in in iOS Safari, and the AASA check through Apple's CDN.
5. **Cut over.** Attach `preview.gogocash.co` (owner-approved). Railway keeps running untouched.
6. **Roll back.** Remove the route. Traffic returns to Railway within seconds.

Exit for production (program track F): 14 days with 0 probe failures, plus every check in step 4.
