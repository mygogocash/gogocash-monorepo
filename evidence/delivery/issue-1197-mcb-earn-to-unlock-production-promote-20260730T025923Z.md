# Production promote — #1197 MyCashback earn-to-unlock

## Correlation

`production:e94c11f1ca12d33eddcbe0ad69b1716fc0687bc8`

## Founder signal

Founder requested **promote production** after preview soak readiness
(2026-07-30). Agent fast-forwarded `preview` → `production` and pushed.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `preview` | `e94c11f1` |
| `production` | `e94c11f1` |
| `main` | `4d747a88` (#1199 preview evidence merge; not yet promoted) |

Rollback tip (previous production): `f4d157cd`.

## Release readiness (promoted tip)

- Tip: `e94c11f1` (#1197 merge)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1197 admin-author (`KunanonJ`)

## Railway production (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `gogocash-api` | `9ae315ca-20b2-480b-9d7d-6ce6030b5290` | SUCCESS | `e94c11f1` |
| `gogocash-admin` | `b72216d8-f6e5-46ec-8085-7dc15d20f99d` | SUCCESS | `e94c11f1` |
| `@gogocash/mobile` | `2ca40461-4e97-405a-ad01-f2a7ade25f66` | SUCCESS | `e94c11f1` |

Lane check: `npm run railway:lane-check` → production trigger contract verified.

## Live smoke

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 |
| `GET https://app.gogocash.co/` | 200 |
| `GET …/apple-app-site-association` | JSON 200 with empty `details` (fail-closed shape; unchanged class from prior tip) |

## Product note

MCB earn-to-unlock gate is live on production API when
`include_mycashback: true` (floors + fee block + 1A pairing). No grandfathering.
