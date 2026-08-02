# #1124 — OOO agent prep (iOS kit + AASA + closed-test names)

Date (UTC): 2026-07-29  
Branch: `cursor/store-release-ooo-agent-prep-2f02`  
Owner: agent (no founder console)

## Shipped

| Item | Path |
| --- | --- |
| iOS App Privacy / ASC / listing paste kit | `apps/app/store/ios/*` |
| Contract tests | `ios-app-privacy-declarations.test.ts` |
| AASA fail-closed JSON | `apps/app/public/.well-known/apple-app-site-association` |
| nginx JSON MIME (no SPA fallback) | `apps/app/nginx.conf.template` |
| Closed-test API env name checklist | `REQUIRED_CLOSED_TEST_API_ENV` in agent-preflight |
| Promote dry-run refresh | below |

## Promote dry-run (`npm run promote:check`)

- `main` `5bdb8fd3` → `preview` `bfb42592`: **PROMOTABLE** (23 commits)
- `preview` → `production` `8e7db2de`: **PROMOTABLE** (10 commits)
- Nothing pushed by agent

## Live note

Until app-web deploys this commit, `/.well-known/apple-app-site-association`
still returns SPA HTML on production. Offline preflight passes; live probe will
fail on AASA until promote + Railway app-web rollout. That failure is the
signal, not a regression of legal/health probes.

## Still founder (when back)

1. L0-01 Firebase files → EAS
2. Promote `main` → `preview` → `production` (push)
3. Closed-test Railway env apply + restart + settlement probe
4. Play / ASC console paste + credentials
