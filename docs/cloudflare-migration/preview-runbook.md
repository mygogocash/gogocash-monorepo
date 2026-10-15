# Cloudflare preview runbook (founder)

What stands between the preview lane and testing the customer web, the admin web panel and the API on Cloudflare, in order. It complements the [approved program](../migration/approved-program.md) (phases P0–P2 and track F); the data migration has its own runbooks in [docs/migration](../migration/README.md).

## Where each surface stands (2026-10-10)

| Surface         | Code                                                                                                                                      | On Cloudflare (preview test hosts)                                                                                                                                                                                                                                               | Next                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Customer web    | `apps/app/edge/` (#3418): one route contract shared with nginx, a Worker over Workers Static Assets, the preview config, and `probe.mjs`. | Not uploaded yet. The upload uses the static files of the scanned `:preview` image, which needs read access to GitHub's container registry on the uploading machine.                                                                                                             | Upload, then the probe, OAuth redirect, iOS Safari sign-in and AASA checks on a test host.             |
| Admin web panel | `apps/admin` on OpenNext (#3421). Upstream: the gateway's `AdminUpstream` (D2 phase 2, #3444); the synthetic API (#3427) is the fallback. | **Live** at `cf-test-admin.gogocash.co`, with the synthetic API Worker behind its binding. End to end 10/10: sign-in, refusals, BFF fixtures `private, no-store`, sign-out, recovery, `/api/mock` closed. Cookies are `__Host-`/`__Secure-` with HttpOnly, Secure and SameSite.  | Staff Cloudflare Access on the test host; the two idle-disconnect cases; static pages send `s-maxage`. |
| API             | `infra/cloudflare/gateway/` (#3422): a pass-through gateway with header rebuild and a proof endpoint.                                     | **Live** at `cf-test-api.gogocash.co`, forwarding to `api-preview`. 7/7: `/health` byte-identical, `/app-chrome` identical, CORS unchanged, identity encoding when the client sends no `Accept-Encoding`. Overhead from the founder's machine is about p50 +3 ms and p95 +10 ms. | The edge secret, then the rest of the spike list (step 4).                                             |

`preview.gogocash.co`, `admin-preview.gogocash.co` and `api-preview.gogocash.co` still serve from Railway. The `cf-test-*` hosts are throwaway test hosts, and detaching one makes its Worker unreachable again.

## 1. Clear the preview credential gate (founder only)

The program's [P0 hard gate](../migration/approved-program.md#p0-hard-gate) allows **no new Cloudflare credential** until H0 step 3 passes. H0 step 3 includes GitHub Team and branch protection. On 2026-10-10 the founder chose to keep the organization on GitHub Free, where a private repository can have neither. The preview lane therefore follows draft [Amendment A1.17](../migration/approved-program.md#amendment-a117) (ledger [W-2](../migration/ledger/entries/2026-10-10-w-2-github-free-preview-cloudflare.md)):

1. Merge the A1.17 pull request. That merge approves the amendment and its residual risk.
2. Finish the **#2785 human actions 1–5** (credential revocation and rotation; see the private risk register).
3. Get a clean hidden-code branch sweep and provenance PASS on `main`.
4. Record a read-only list of the account's Workers in the W-2 entry and set its `result` to `PASS`.

Production still needs H0 step 3 in full ([G2 ledger entry](../migration/ledger/entries/2026-10-06-g2-branch-protection.md)), or a later amendment.

Status on 2026-10-10: steps 1–3 are done (#3425, #3428). Step 4 found 27 Workers in the account, including production Workers and other businesses' sites, and a Workers Scripts:Edit token cannot be narrowed below all of them. So no token was created, and W-2 stays `PENDING-FOUNDER`.

## 2. How preview versions are uploaded

**For now, from the founder's machine.** The founder chose this on 2026-10-10 (ledger [cf-preview-upload-founder-mac](../migration/ledger/entries/2026-10-10-cf-preview-upload-founder-mac.md)). Uploads use the wrangler login already on that machine, so no new credential exists. Each upload:

1. Runs the verify job's checks locally on a `main` commit: GitHub signature verification, `scripts/check-hidden-code.mjs --ref <sha>` and `scripts/check-commit-provenance.mjs`.
2. Pins `CLOUDFLARE_ACCOUNT_ID` to the GoGoCash account, because the same login reaches another account.
3. Keeps `workers_dev` off and declares no route in the config.

**Telemetry (P1 item 7).** A Worker's Workers Logs, Traces, Logpush and Tail Worker policy is its `telemetry` entry in `infra/cloudflare/workers.json`. Each config must declare `observability`, `logpush`, `tail_consumers` and `streaming_tail_consumers` explicitly, equal to that entry (`scripts/cloudflare-config.test.mjs`). Checked against wrangler 4.146.0:
- `observability` and `logpush` never travel with an upload. Only a `versions deploy` that loads the config (`--config`), or the dashboard, sets them.
- `tail_consumers` travel with each uploaded version and apply when that version is deployed. All seven configs declare `tail_consumers: []`, so the first upload after this policy merged sends an empty list.
- Streaming tail consumers change only through a config-loading deploy or the dashboard.
- A `versions deploy` without `--config` PATCHes none of the four settings. The deployed version still applies the `tail_consumers` it was uploaded with, so an uploaded `[]` can remove a Tail Worker attached in the dashboard. Wrangler's upload notice says that changes to `logpush` and `tail_consumers` take effect after the next `versions deploy`.
- **Gate 2, founder.** Before any `versions deploy` that moves traffic to a version uploaded after this policy merged, and before any deploy that loads `--config`, record in a ledger entry under `docs/migration/ledger/entries/` what the dashboard shows for that Worker: Workers Logs (invocation logs included), Traces and Issues; its Logpush flag and any account Logpush job on `workers_trace_events`; and its Tail Workers and streaming tail consumers. Read the same settings again after the deploy. Agents cannot read Cloudflare, so this step is the founder's.

**Later, a CI token, once a preview-only Cloudflare account exists:**

After step 1, create **one Cloudflare API token** with the account permission Workers Scripts:Edit and nothing else. It gets no DNS, route, Access or other zone permission, so routes stay human-held. Set an expiry of 90 days or less.

- Store it only as the Depot secrets `CLOUDFLARE_WORKERS_PREVIEW_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- They are used by `.depot/workflows/workers-deploy.yml` (#3423). That workflow is dispatch-only and verifies `main` and provenance before the token is readable. It runs `wrangler versions upload --tag <sha>`, which never attaches traffic.
- Worker secrets go through `scripts/cloudflare-apply-secrets.sh` (#3424). It reads a gitignored file and passes values on stdin only. They are:
  - the gateway's edge proof
  - the admin's session URL and session secret
  - the synthetic API's sign-in password (D2)

  The admin takes no API URL: on Workers its only upstream is one service binding, the gateway's `AdminUpstream` entrypoint (D2 phase 2, #3444), or the synthetic API Worker as the fallback.

### Identity, known-good versions and rollback (P1 delivery)

- **Identity.** Run `CLOUDFLARE_WORKER_NAME=<registered Worker> CLOUDFLARE_EXPECTED_SHA=<40-hex commit SHA> CLOUDFLARE_ACCOUNT_ID=<32-hex account id> node scripts/cloudflare-deployment-identity.mjs`. It passes only when one tagged version serves 100%.
  - Identity proves which tagged version serves 100%, not that it works. Smoke-test a version before it is recorded as known-good. For example, a CI upload of the gateway carries no `ORIGIN_BASE`, so it would answer 503.
  - `wrangler secret put` deploys a new untagged version at once, so identity then FAILs. After any secret change, make a tagged upload and deploy it before identity. Prefer `wrangler versions secret put`, which deploys nothing.
- **Known-good.** A version joins `knownGood` in `infra/cloudflare/workers.json` only through a reviewed pull request, with an evidence ledger entry in `docs/migration/ledger/entries/` that records identity PASS and smoke results.
  - A live rollback refuses a registry that differs from `origin/main`.
  - The pruning rule: no version older than the Worker's newest Durable Object migration or its last secret rotation.
- **Rollback.** Dry run first: `node scripts/cloudflare-rollback.mjs --worker <name> --version <id> --dry-run`.
  - A live run is Gate 2 and runs only from a checkout of `origin/main`.
  - The registry accepts only preview Workers; registering a production Worker is a Gate 1 change.
- **admin-mcp.** Its config still declares its custom domain, so under §2 rule 3 its first upload waits for the founder's decision to move the domain out of `packages/admin-mcp/wrangler.jsonc`. Rule 3 itself is unchanged.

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
