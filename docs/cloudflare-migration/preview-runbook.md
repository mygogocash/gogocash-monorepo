# Cloudflare preview runbook (founder)

What stands between the preview lane and testing the customer web, the admin web panel and the API on Cloudflare, in order. It complements the [approved program](../migration/approved-program.md) (phases P0–P2 and track F); the data migration has its own runbooks in [docs/migration](../migration/README.md).

## Where each surface stands (2026-10-10)

| Surface         | Code                                                                                                                                      | Local proof                                                                                                                                                                                                        | Blocked on                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Customer web    | `apps/app/edge/` (#3418): one route contract shared with nginx, a Worker over Workers Static Assets, the preview config, and `probe.mjs`. | A real web export served by `wrangler dev`: nginx's status and headers on every route class; the app renders with no CSP violations; the probe passes 63 / 63.                                                     | The preview credential gate (step 1), then deploy and cutover (steps 1–4).                                             |
| Admin web panel | `apps/admin` OpenNext build and preview config (#3421). The BFF fix shipped as #3416.                                                     | 21 of 23 browser acceptance cases under `wrangler dev`. The 2 idle-disconnect cases cannot be proven locally.                                                                                                      | The preview credential gate (step 1), Workers Paid (D1) and the synthetic upstream (D2).                               |
| API             | `infra/cloudflare/gateway/` (#3422): a pass-through gateway with header rebuild and a proof endpoint.                                     | Under `wrangler dev`: a 10 MB body byte-identical, forged identity and edge headers replaced. Against the real preview API: `/health` byte-identical, `/app-chrome` identical after decompression, CORS unchanged. | The preview credential gate (step 1), then the throwaway-host spike. The full API rewrite follows the program's waves. |

Nothing is deployed and no route exists. Railway serves every lane until a cutover step below.

## 1. Clear the preview credential gate (founder only)

The program's [P0 hard gate](../migration/approved-program.md#p0-hard-gate) allows **no new Cloudflare credential** until H0 step 3 passes. H0 step 3 includes GitHub Team and branch protection. On 2026-10-10 the founder chose to keep the organization on GitHub Free, where a private repository can have neither. The preview lane therefore follows draft [Amendment A1.17](../migration/approved-program.md#amendment-a117) (ledger [W-2](../migration/ledger/entries/2026-10-10-w-2-github-free-preview-cloudflare.md)):

1. Merge the A1.17 pull request. That merge approves the amendment and its residual risk.
2. Finish the **#2785 human actions 1–5** (credential revocation and rotation; see the private risk register).
3. Get a clean hidden-code branch sweep and provenance PASS on `main`.
4. Record a read-only list of the account's Workers in the W-2 entry and set its `result` to `PASS`.

Production still needs H0 step 3 in full ([G2 ledger entry](../migration/ledger/entries/2026-10-06-g2-branch-protection.md)), or a later amendment.

## 2. One scoped deploy credential

After step 1, create **one Cloudflare API token** with the account permission Workers Scripts:Edit and nothing else. It gets no DNS, route, Access or other zone permission, so routes stay human-held. Set an expiry of 90 days or less.

- Store it only as the Depot secrets `CLOUDFLARE_WORKERS_PREVIEW_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- They are used by `.depot/workflows/workers-deploy.yml` (#3423). That workflow is dispatch-only and verifies `main` and provenance before the token is readable. It runs `wrangler versions upload --tag <sha>`, which never attaches traffic.
- Worker secrets go through `scripts/cloudflare-apply-secrets.sh` (#3424). It reads a gitignored file and passes values on stdin only. They are:
  - the gateway's edge proof
  - the admin's session URL and session secret
  - the synthetic API's sign-in password (D2)

  The admin takes no API URL: on Workers its only upstream is the synthetic API Worker's binding.

## 3. Decisions (approved 2026-10-10)

The founder approved D1–D4 as recommended on 2026-10-10.

| #   | Decision                             | Recommendation                                                                                                                                                                                         |
| --- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Workers plan                         | **Workers Paid**. The admin bundle is 4.16 MB compressed; the free plan's limit is 3 MB.                                                                                                               |
| D2  | How the admin Worker reaches the API | **A synthetic preview service binding first, then an Access-authenticated upstream.** Workers cannot reach Railway's private API host, and the admin must not fall back to a public production origin. |
| D3  | Preview-only admin session secret    | A new value for preview only. Never reuse production session material.                                                                                                                                 |
| D4  | Order of the cutovers                | Customer web first (static, lowest risk), then the API gateway, then the admin.                                                                                                                        |

## 4. Per-surface preview steps (each owner-approved)

For each surface:

1. **Upload a version** with the deploy workflow. Nothing changes for users.
2. **Test it on a throwaway host** pointed at that version:
   - Customer web: `node apps/app/edge/probe.mjs https://<test-host>` (contract and per-route CSP), the Firebase OAuth redirect check, a manual iOS Safari Google sign-in, and the AASA file through Apple's CDN.
   - Admin: the browser acceptance suite, including the two idle-disconnect cases, plus staff Access identity tests.
   - API gateway: the client IP, signed Stripe and RevenueCat webhooks, an Involve postback, a 10 MB upload and a 25 s mint. Gateway overhead must be p95 ≤ 10 ms.
3. **Cut over** by attaching the preview hostname. Railway keeps running untouched.
   - Before the customer web cutover, make the zone respect origin cache headers on `/robots.txt` and `/sw.js`. On 2026-10-10 the preview zone served both with `Cache-Control: max-age=14400` instead of `no-cache`, so a browser can keep a stale service worker for up to 4 hours. The probe reports it, and a Worker cannot fix it ([apps/app/edge/README.md](../../apps/app/edge/README.md#contract-probe)).
4. **Roll back** by removing the route. Traffic returns to Railway within seconds.

Program exit before production: customer web 14 days with 0 probe failures; API gateway 7 days at 100% of preview traffic with 0 gateway 5xx.

## What stays on Railway for now

The NestJS API and worker, MongoDB and the sync bridge stay on Railway. The program moves the API to Workers wave by wave (W1–W7) and the data to Postgres through the zero-loss stages. Retiring Railway is its final phase (P11 PC-E), not part of this preview runbook.
