# Promote preview → production — #1196 wallet metric consistency

## Correlation

`production:6556ee588f047141a2e06e250119cf98d880c77d`

## Founder signal

Founder requested **promote to preview > production** (2026-07-30) after
PR [#1205](https://github.com/mygogocash/gogocash-monorepo/pull/1205) merged to
`main`. Agent ran `promote:check` → `promote:preview` + push → preview soak →
`promote:production` + push.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `6556ee58` |
| `preview` | `6556ee58` |
| `production` | `6556ee58` |

Rollback tip (previous production / preview): `4037fcfb`.

```bash
git push origin 4037fcfba77966bf516a71c1fa9d8b53cb7534ee:production
git push origin 4037fcfba77966bf516a71c1fa9d8b53cb7534ee:preview
```

## Release readiness (promoted tip)

- Tip: `6556ee58` (Merge PR #1205)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1205 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified

## Preview lane

| Check | Result |
| --- | --- |
| Push `preview` | `4037fcfb..6556ee58` |
| Depot Images | SUCCESS |
| Pre-deploy verify | SUCCESS |
| Railway `gogocash-api-preview` / `gogocash-admin-preview` | commit status SUCCESS (deploy SKIPPED — no api/admin path delta) |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 → `/signin` |
| `GET https://preview.gogocash.co/` | 200 (digest-pinned GHCR image; not auto-repinned this promote) |

## Railway production (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `@gogocash/mobile` | `0657b704-3464-414d-a89a-1f7311ca43db` | SUCCESS | `6556ee58` |
| `gogocash-api` | `6d1657d2-9e79-4033-8590-e984b6bce5c4` | SKIPPED | `6556ee58` (path filter; still serving prior SUCCESS `9ae315ca` / `e94c11f1`) |
| `gogocash-admin` | `6c5a759c-4a0d-4a13-bd3b-a4eefc28f1da` | SKIPPED | `6556ee58` (path filter; still serving prior SUCCESS `b72216d8` / `e94c11f1`) |

GitHub commit statuses for production services: all SUCCESS after mobile finished.

## Live smoke (production)

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 |
| `GET https://app.gogocash.co/` | 200 (`Last-Modified: Thu, 30 Jul 2026 05:24:58 GMT`) |

## Product note

Wallet Total Accumulated / summary gate fix is **customer-app only** (`apps/app`).
Production web (`app.gogocash.co`) picked it up via `@gogocash/mobile` SUCCESS.
Native store clients need an Expo OTA (or next EAS) if they are not on the
web export. Preview web stays on the pinned GHCR digest until an explicit
image cutover.
