# Preview promote — #1197 MyCashback earn-to-unlock

## Correlation

`preview:e94c11f1ca12d33eddcbe0ad69b1716fc0687bc8`

## Founder signal

Founder merged [#1197](https://github.com/mygogocash/gogocash-monorepo/pull/1197)
(2026-07-30). Agent promoted `main` → `preview` (production parked for soak).

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `e94c11f1` |
| `preview` | `e94c11f1` |
| `production` | `f4d157cd` (unchanged) |

## Release readiness (tip)

- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1197 admin-author (`KunanonJ`)

## Railway preview (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `gogocash-api-preview` | `a2ee656b-b369-40c0-a2ea-89a97101d67e` | SUCCESS | `e94c11f1` |
| `gogocash-admin-preview` | `c8ee786c-88c4-4175-9673-394574ec1030` | SUCCESS | `e94c11f1` |
| `gogocash-app-preview` | (unchanged digest pin) | Online | image `ghcr.io/mygogocash/gogocash-app-web@sha256:18e7b1f997b267c1c923ae9efd71ea6aa7c9879d94b1f8ff4302b1722f736d97` |

Lane check: `RAILWAY_EXPECTED_PREVIEW_APP_IMAGE` set to the digest above →
preview trigger contract verified.

## Live smoke

| Check | Result |
| --- | --- |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 |
| `GET https://preview.gogocash.co/` | 200 |
| `GET …/apple-app-site-association` | JSON 200 (empty `details` — same pinned app digest; not moved by this promote) |

## Product soak (manual)

MCB companion gate needs an authenticated withdraw with `include_mycashback: true`:

- available GGC &lt; 50 → block
- GGC withdraw &lt; 25 or paired MCB &lt; 25 → block
- GGC amount &lt; fee → block
- happy path: avail 50, withdraw 25+25, fee 20 → nets as contracted

## Production

Not promoted. `npm run promote:check` reports production PROMOTABLE
(ff 3 commits → `e94c11f1`) after founder go.
