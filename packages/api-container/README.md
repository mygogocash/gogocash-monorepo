# `@gogocash/api-container`

Cloudflare Worker + Durable Object Container harness wrapping [`apps/api/Dockerfile`](../../apps/api/Dockerfile) for Phase 3 (preview) and Phase 4 (production) of the Railway → Cloudflare migration.

## Architecture

- **Worker entrypoint ([`src/worker.ts`](./src/worker.ts)):** Routes requests to `ApiContainer` Durable Object instances (`locationHint: "apac-se"`, nearest to Neon AWS Singapore `ap-southeast-1`).
- **Controller ([`src/container-controller.ts`](./src/container-controller.ts)):** Single-flight cold-start orchestration, `/health` readiness retry on port `8080`, inactivity timeout enforcement, sanitized HTTP/WebSocket forwarding, and value-free `GET /__container/status`.
- **Config ([`src/config.ts`](./src/config.ts)):** Explicit runtime environment-variable allowlist (`CONTAINER_FORWARDED_ENV_KEYS`). Worker bindings and control vars never enter the container; missing core DB/JWT vars fail closed with HTTP `503 CONTAINER_ENV_INCOMPLETE`.
- **Checked-in [`wrangler.jsonc`](./wrangler.jsonc):** Stays route-free, secret-free, and placeholder-safe (`workers_dev: false`, `preview_urls: false`, `instance_type: "standard-1"`, `constraints.regions: ["APAC"]`).

## Preview & Production Readiness Gates

1. **Neon RTT benchmark (Stage 0 S0.20 finding):** The 72h probe (`cf-container-tests-s0-20`) showed `0` restarts over 1,414+ consecutive minutes, but Cloudflare placed the APAC container in `icn05` (Seoul), measuring `~77.5 ms` p50 TCP RTT to Neon Singapore (`ap-southeast-1`) vs. the `<= 5 ms` target on Railway Singapore (`sin1`). Before cutting over production `api.gogocash.co`, measure real end-to-end latency on `api-preview.gogocash.co` under Cloudflare Containers.
2. **Scheduler ownership:** Never enable `CRON_ENABLED=true` on Cloudflare Containers while Railway `gogocash-worker` is active. Enable `SCHEDULER_LOCK_ENABLED=1` and verify single-stack ownership per [`knowledge/delivery/kill-switches.md`](../../knowledge/delivery/kill-switches.md).
3. **Instant rollback:** Keep Railway `gogocash-api-preview` / `gogocash-api` warm and proxied CNAMEs intact during the soak window so removing the Cloudflare Zone Worker Route reverts traffic immediately.

## Deployment & Runtime Attestation

- **Depot CI workflow ([`cloudflare-api-container.yml`](../../.depot/workflows/cloudflare-api-container.yml)):** Manual `workflow_dispatch` from `main` or `preview` builds `apps/api/Dockerfile` (`linux/amd64`, `--no-cache`) remotely on Depot, pushes to `registry.cloudflare.com`, deploys `gogocash-api-preview` using an ephemeral `$RUNNER_TEMP` Wrangler config, and verifies live `/__container/status`, `/offer/deployment-proof`, `/health`, `/health/ready`, and `/legal-documents/readiness` on `https://api-cf-preview.gogocash.co`.
- **Runtime-attested environment & revision:** Cloudflare Containers automatically injects `CLOUDFLARE_APPLICATION_ID` inside the container (never forwarded via `CONTAINER_FORWARDED_ENV_KEYS`). `apps/api` accepts `CLOUDFLARE_DEPLOYMENT_ENVIRONMENT` and 40-hex `CLOUDFLARE_GIT_COMMIT_SHA` only when `CLOUDFLARE_APPLICATION_ID` is present, so preview deployments boot without `POSTGRES_PRODUCTION_ENABLED=1` and serve `/offer/deployment-proof` while preserving fail-closed behavior outside Cloudflare Containers.

## Local Verification

```bash
npm run typecheck -w @gogocash/api-container
npm run lint:ci -w @gogocash/api-container
npm run test -w @gogocash/api-container
```
