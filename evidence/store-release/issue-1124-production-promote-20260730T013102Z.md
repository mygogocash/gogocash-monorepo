# #1124 — production promote `preview → production` (20260730T013102Z)

## Promote

| Field | Value |
| --- | --- |
| Lane | `preview` → `production` (`git merge --ff-only`) |
| Previous production tip | `8e7db2de4cfecd2b1688f056cc173d97ccfd4f6e` |
| New tip (all lanes) | `44a9c59bde0a7612465c4fa9754b2b5dd54f44a0` |
| Commits fast-forwarded | 39 |
| Release readiness | PASS — CI gate + DevSecOps success; trusted review PR #1188 (admin-author) |
| Push | `git push origin production` (2026-07-30T01:27Z) |

Rollback: restore `production` to `8e7db2de…` only via an explicit founder-approved
reconcile — do not force-push money-path history without a written plan.

## Railway production deploys (env `b24540c5-…`)

| Service | Deploy id | Status | Created (UTC) |
| --- | --- | --- | --- |
| `gogocash-api` | `e01c0beb-1df8-4ab3-a1e5-693c6b60c82a` | SUCCESS | 2026-07-30T01:27:40Z |
| `gogocash-admin` | `1b1beb96-03df-4024-8e93-39e99aad9789` | SUCCESS | 2026-07-30T01:27:41Z |
| `@gogocash/mobile` | `0f4b85b4-8672-4cfe-81d8-79f8d347a3b2` | SUCCESS | 2026-07-30T01:27:41Z |

Production app-web remains on the **GitHub Dockerfile** source (not GHCR digest
pin). Exact-digest cutover for `app.gogocash.co` stays R0 per
`docs/depot-railway-image-cutover.md`.

## Depot Images

| Field | Value |
| --- | --- |
| Check | `Images (Depot → GHCR) / Candidate · scan · promote digest` |
| Window | started 2026-07-30T01:27:45Z → completed 2026-07-30T01:28:50Z |
| Conclusion | success |
| Check URL | https://github.com/mygogocash/gogocash-monorepo/runs/90753435204 |

## Live production probes (post-deploy)

| Probe | Result |
| --- | --- |
| `https://api.gogocash.co/health` | `{"status":"ok"}` |
| `https://app.gogocash.co/` | HTTP 200 |
| `https://admin.gogocash.co/` | HTTP 307 |
| `/.well-known/apple-app-site-association` | `content-type: application/json`, fail-closed `details: []` |
| `/.well-known/assetlinks.json` | `[]` JSON |
| `npm run railway:lane-check` | production trigger contract verified |
| `npm run store-release:agent-preflight:live` | **PASS** |
