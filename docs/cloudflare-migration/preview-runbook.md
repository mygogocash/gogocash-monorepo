# Cloudflare preview runbook (founder)

What stands between the preview lane and testing the customer web, the admin web panel and the API on Cloudflare, in order. It complements the [approved program](../migration/approved-program.md) (phases P0–P2 and track F); the data migration has its own runbooks in [docs/migration](../migration/README.md).

## Where each surface stands (2026-10-10)

| Surface         | Code                                                                                                                     | Local proof                                                                                                                          | Blocked on                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Customer web    | `apps/app/edge/` (#3418): one route contract shared with nginx, a Worker over Workers Static Assets, the preview config. | A real web export served by `wrangler dev`: nginx's status and headers on every route class; the app renders with no CSP violations. | Gate G2, then deploy and cutover (steps 1–4).                                             |
| Admin web panel | `apps/admin` OpenNext build and preview config (admin OpenNext PR). The BFF fix shipped as #3416.                        | 21 of 23 browser acceptance cases under `wrangler dev`. The 2 idle-disconnect cases cannot be proven locally.                        | Gate G2, the upstream decision (D2) and the Workers plan (D3).                            |
| API             | `infra/cloudflare/gateway/` (gateway PR): a pass-through gateway with header rebuild and a proof endpoint.               | Under `wrangler dev`: a 10 MB body byte-identical, forged identity and edge headers replaced.                                        | Gate G2, then the throwaway-host spike. The full API rewrite follows the program's waves. |

Nothing is deployed and no route exists. Railway serves every lane until a cutover step below.

## 1. Clear gate G2 (founder only)

The program's [P0 hard gate](../migration/approved-program.md#p0-hard-gate) allows **no new Cloudflare credential** until H0 step 3 passes. The [G2 ledger entry](../migration/ledger/entries/2026-10-06-g2-branch-protection.md) lists what is still pending:

1. Buy **GitHub Team** for the organization. The repository is on GitHub Free, where branch protection is unavailable.
2. Turn on **branch protection** for `main`, `preview` and `production`: no force-push, and pull requests required.
3. Finish the **#2785 human actions 1–5** (credential revocation and rotation; see the private risk register).
4. Get a clean hidden-code branch sweep and provenance PASS on `main`.
5. Merge the G2 ledger pull request. That merge is the approval record.

## 2. One scoped deploy credential

After G2 passes, create **one Cloudflare API token** that can upload Worker versions on the account and nothing else. It gets no DNS, route or Access permissions; routes stay human-held. Store it only as a Depot secret for the Workers deploy workflow (program P1). That workflow is the next PR in this track: it is dispatch-only, verifies main and provenance before anything runs, and runs `wrangler versions upload --tag <sha>`, which never attaches traffic.

## 3. Decisions needed before deploying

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
   - Customer web: the contract probes, a CSP probe on every route, the Firebase OAuth redirect check, a manual iOS Safari Google sign-in, and the AASA file through Apple's CDN.
   - Admin: the browser acceptance suite, including the two idle-disconnect cases, plus staff Access identity tests.
   - API gateway: the client IP, signed Stripe and RevenueCat webhooks, an Involve postback, a 10 MB upload and a 25 s mint. Gateway overhead must be p95 ≤ 10 ms.
3. **Cut over** by attaching the preview hostname. Railway keeps running untouched.
4. **Roll back** by removing the route. Traffic returns to Railway within seconds.

Program exit before production: customer web 14 days with 0 probe failures; API gateway 7 days at 100% of preview traffic with 0 gateway 5xx.

## What stays on Railway for now

The NestJS API and worker, MongoDB and the sync bridge stay on Railway. The program moves the API to Workers wave by wave (W1–W7) and the data to Postgres through the zero-loss stages. Retiring Railway is its final phase (P11 PC-E), not part of this preview runbook.
