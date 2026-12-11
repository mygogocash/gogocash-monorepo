# `@gogocash/api-container`

Cloudflare Worker + Durable Object Container harness wrapping [`apps/api/Dockerfile`](../../apps/api/Dockerfile) for Phase 3 (preview) and Phase 4 (production) of the Railway → Cloudflare migration.

## Architecture

- **Worker entrypoint ([`src/worker.ts`](./src/worker.ts)):** Routes requests to `ApiContainer` Durable Object instances (`locationHint: "apac-se"`, nearest to Neon AWS Singapore `ap-southeast-1`).
- **Controller ([`src/container-controller.ts`](./src/container-controller.ts)):** Single-flight cold-start orchestration, `/health` readiness retry on port `8080`, inactivity timeout enforcement, sanitized HTTP/WebSocket forwarding, and value-free `GET /__container/status`.
- **Config ([`src/config.ts`](./src/config.ts)):** Explicit runtime environment-variable allowlist (`CONTAINER_FORWARDED_ENV_KEYS`). Worker bindings and control vars never enter the container; missing core DB/JWT vars fail closed with HTTP `503 CONTAINER_ENV_INCOMPLETE`.
- **Checked-in [`wrangler.jsonc`](./wrangler.jsonc):** Stays route-free, secret-free, and placeholder-safe (`workers_dev: false`, `preview_urls: false`, `scheduling_policy: "durable_object"`, `API_CONTAINER_INSTANCE_TYPE: "standard-1"`).

## Preview & Production Readiness Gates

1. **Neon RTT & Singapore placement (Stage 0 S0.20 + Phase 4 probe):** Under the deprecated `default` policy (`constraints.regions: ["APAC"]`), Cloudflare placed containers in Seoul (`icn05`/`icn07`, `~75.6 ms` p50 TCP RTT to Neon Singapore and `483 ms` p50 on `/offer`). Switching to `scheduling_policy: "durable_object"` with `locationHint: "apac-se"` colocates containers directly in **Singapore (`sin22`)** at **`3.07 ms` p50 TCP RTT** to AWS Singapore (`ap-southeast-1`), matching Railway `sin1` while preserving Cloudflare's `0`-restart Firecracker uptime (`1,786/1,786` consecutive beats in S0.20).
2. **Scheduler ownership:** Never enable `CRON_ENABLED=true` on Cloudflare Containers while Railway `gogocash-worker` is active. Enable `SCHEDULER_LOCK_ENABLED=1` and verify single-stack ownership per [`knowledge/delivery/kill-switches.md`](../../knowledge/delivery/kill-switches.md).
3. **Instant rollback:** Keep Railway `gogocash-api-preview` / `gogocash-api` warm and proxied CNAMEs intact during the soak window so removing the Cloudflare Zone Worker Route reverts traffic immediately.

## Deployment & Runtime Attestation

- **Depot CI workflow ([`cloudflare-api-container.yml`](../../.depot/workflows/cloudflare-api-container.yml)):** Manual `workflow_dispatch` from `main`, `preview`, or `production` builds `apps/api/Dockerfile` (`linux/amd64`, `--no-cache`, `--metadata-file`) remotely on Depot, pushes to `registry.cloudflare.com`, captures the exact `sha256:` image digest, deploys `gogocash-api-preview` (`https://api-cf-preview.gogocash.co`) or `gogocash-api` (`https://api-cf-prod.gogocash.co`) using an ephemeral `$RUNNER_TEMP` Wrangler config (`scheduling_policy: "durable_object"`, digest-pinned `images.api.image`, `API_CONTAINER_INSTANCE_TYPE=standard-1`, pinned scheduler brakes `CRON_ENABLED=false`, `TELEGRAM_POLLER_ENABLED=false`, `SCHEDULER_LOCK_ENABLED=1`) with automatic `wrangler rollback` on failure, and verifies live `/__container/status`, `/offer/deployment-proof` (200 on preview, 503 fail-closed on production), `/health`, `/health/ready`, and `/legal-documents/readiness`.
- **Worker container mode (`API_CONTAINER_ROLE=worker`):** Reuses the same `apps/api/Dockerfile` image with `dist/worker` entrypoint override, clamps pool size to `1` (single-owner scheduler invariant), rejects public HTTP traffic with `404 WORKER_HTTP_DISABLED`, and exposes a minimal internal `GET /health` listener inside `dist/worker` only when `CLOUDFLARE_APPLICATION_ID` or `WORKER_HEALTH_PORT` is set.
- **Runtime-attested environment & revision:** Cloudflare Containers automatically injects `CLOUDFLARE_APPLICATION_ID` inside the container (never forwarded via `CONTAINER_FORWARDED_ENV_KEYS`). `apps/api` accepts `CLOUDFLARE_DEPLOYMENT_ENVIRONMENT` and 40-hex `CLOUDFLARE_GIT_COMMIT_SHA` only when `CLOUDFLARE_APPLICATION_ID` is present, so preview deployments boot without `POSTGRES_PRODUCTION_ENABLED=1` and serve `/offer/deployment-proof` while preserving fail-closed behavior outside Cloudflare Containers and in production.

## Local Verification

```bash
npm run typecheck -w @gogocash/api-container
npm run lint:ci -w @gogocash/api-container
npm run test -w @gogocash/api-container
```
