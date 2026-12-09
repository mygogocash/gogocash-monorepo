# Customer Web Worker Production Cutover & Rollback Runbook (W.5 / #6452)

> **Owner:** Founder + Platform Engineering
> **Related specs:** [customer-web-on-workers.md](../migration/customer-web-on-workers.md), [wrangler.jsonc](../../packages/customer-web-worker/wrangler.jsonc)
> **Automation tools:** [worker-w5-compare.mjs](../../scripts/worker-w5-compare.mjs), [worker-deploy-gate.mjs](../../scripts/worker-deploy-gate.mjs)

## 0. Safety Guardrails (Mandatory)

- **No agent session may touch production Cloudflare routes or `origin/production`.** All production DNS/route attachments require explicit founder execution/approval.
- **Keep Railway CNAMEs intact** throughout W.5 and the 48-hour watch period so rollback is a single Worker route removal (`< 5s`), with no DNS propagation lag.
- **Preserve `gogocash-og` Worker routes.** When attaching `/*` routes for `gogocash-customer-web` on `app.gogocash.co`, `gogocash.co`, and `www.gogocash.co`, verify existing `gogocash-og` routes remain untouched (do not delete or overwrite them).

---

## 1. Preconditions (Before Preview Rollback Drill & Production Switch)

1. Confirm `origin/production` and Railway `app-web` are synced and healthy on the target release SHA (`EXPECTED_SHA`):
   - Verify `npm run promote:status` reports the Railway deployment matches `EXPECTED_SHA`.
   - Confirm Railway custom domains (`app.gogocash.co`, `gogocash.co`, `www.gogocash.co`) and TLS certificates remain attached to the Railway web service.
2. Confirm Worker deploy parity gate passes locally/in CI:
   ```bash
   node scripts/worker-deploy-gate.mjs --pre-deploy
   ```
3. Build and deploy the `gogocash-customer-web` Worker (concrete `FIREBASE_HELPER_HOST`, `SHARE_API_HOST`, and `WORKER_COMMIT=$EXPECTED_SHA` vars injected at deploy time; `workers_dev: false`, `preview_urls: false` retained in `packages/customer-web-worker/wrangler.jsonc`).

---

## 2. Same-Day Preview Rollback Drill (`< 5s` Target)

Execute on preview (`worker-preview.gogocash.co` / `preview.gogocash.co`) on the same day before switching production:

1. **Capture pre-drill Railway preview baseline** (or compare against Worker preview):
   ```bash
   node scripts/worker-w5-compare.mjs --capture-baseline \
     --origin https://preview.gogocash.co \
     --out /tmp/preview-baseline.json
   ```
2. **Verify preview Worker parity before removal:**
   ```bash
   node scripts/worker-w5-compare.mjs --compare \
     --baseline /tmp/preview-baseline.json \
     --origin https://worker-preview.gogocash.co \
     --expected-origin worker \
     --expected-commit "$EXPECTED_SHA"
   ```
3. **Start timer & remove preview Worker route** (`preview.gogocash.co/*` or test route) while leaving the Railway CNAME intact.
4. **Verify Railway immediately answers (`< 5s`):**
   ```bash
   node scripts/worker-w5-compare.mjs --compare \
     --baseline /tmp/preview-baseline.json \
     --origin https://preview.gogocash.co \
     --expected-origin railway \
     --expected-commit "$EXPECTED_SHA"
   ```
   Confirm `originProof.railwayRequestId` (`x-railway-request-id`) is non-null, `originProof.workerCommit` (`x-gogocash-worker-commit`) is `null`, and record the measured elapsed time (`< 5s`) in the W.5 log.

---

## 3. W.5 Production Cutover Sequence

Run in this exact order:

1. **Sync `origin/production` & Railway `app-web` first** so the rollback target serves the exact `EXPECTED_SHA`.
2. **Capture production Railway baseline before switching:**
   ```bash
   node scripts/worker-w5-compare.mjs --capture-baseline \
     --origin https://app.gogocash.co \
     --out /tmp/prod-baseline.json
   ```
   (Optional live pre-check against `worker-preview` or staged Worker via `--live-pair --reference https://app.gogocash.co --candidate https://worker-preview.gogocash.co`.)
3. **Build & deploy production `gogocash-customer-web` Worker** with `WORKER_COMMIT=$EXPECTED_SHA` and production proxy host vars.
4. **Attach production Worker routes (`/*`):**
   - `app.gogocash.co/*` -> `gogocash-customer-web`
   - `gogocash.co/*` -> `gogocash-customer-web`
   - `www.gogocash.co/*` -> `gogocash-customer-web`
   - Confirm **Railway CNAMEs remain intact** and **`gogocash-og` routes remain intact**.
5. **Verify post-switch production parity & live Worker version immediately:**
   ```bash
   node scripts/worker-w5-compare.mjs --compare \
     --baseline /tmp/prod-baseline.json \
     --origin https://app.gogocash.co \
     --expected-origin worker \
     --expected-commit "$EXPECTED_SHA"

   node scripts/worker-deploy-gate.mjs --verify-live \
     --origin https://app.gogocash.co \
     --expected-commit "$EXPECTED_SHA"
   ```
   Confirm exit code `0`, `x-gogocash-worker-commit == $EXPECTED_SHA`, `/env-manifest.json` `.commit` matches, `/nonexistent-source.js.map` stays `404` (never `200 application/json`), and `/%5Cgogocash.co@evil.example/` never emits an open-redirect `Location`.

---

## 4. Production Rollback Runbook (`< 5s`)

Trigger immediately on any 5xx spike, auth/proxy regression, or failed post-switch probe:

1. **Remove the `gogocash-customer-web` `/*` Worker routes** on `app.gogocash.co`, `gogocash.co`, and `www.gogocash.co`.
   - Do **not** remove `gogocash-og` routes.
   - Do **not** alter Railway CNAME records (traffic falls straight back to Railway).
2. **Verify Railway origin answers cleanly:**
   ```bash
   node scripts/worker-w5-compare.mjs --compare \
     --baseline /tmp/prod-baseline.json \
     --origin https://app.gogocash.co \
     --expected-origin railway \
     --expected-commit "$EXPECTED_SHA"
   ```
   Also spot-check `curl -sI https://app.gogocash.co/ | grep -i x-railway-request-id` returns a valid request id and `x-gogocash-worker-commit` is absent.

---

## 5. 48-Hour Post-Switch Observation Watch (Gate Before `#6453`)

Before closing `#6452` or starting `#6453` (retire nginx web image), observe and record for 48 hours:

- **Error rate:** Zero sustained 5xx increase on `/`, `/shop/*`, `/__/auth/*`, `/ingest/*`, or `/q/`, `/s/`, `/i/` routes.
- **Worker telemetry:** Invocation volume, CPU time, and subrequest budget within Cloudflare Workers thresholds.
- **Web Vitals / Performance:** Compare LCP, INP, CLS, and TTFB against the pre-switch Railway baseline.
- **Rollback readiness:** Railway `app-web` remains updated in sync with `origin/production` throughout the 48-hour window.
