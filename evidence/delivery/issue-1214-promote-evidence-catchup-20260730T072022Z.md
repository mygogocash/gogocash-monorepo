# Promote main → preview → production — #1214 evidence catch-up

## Correlation

`production:a2cf83e57f42f2ef1b3d8e860775ba9205bb9b9c`

## Founder signal

Founder requested **Promote** (2026-07-30) after PR
[#1214](https://github.com/mygogocash/gogocash-monorepo/pull/1214) merged to
`main`. Docs-only tip catch-up so `preview` / `production` match `main`.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `a2cf83e5` |
| `preview` | `a2cf83e5` |
| `production` | `a2cf83e5` |

Rollback tip (previous production / preview): `b1443357`.

```bash
git push origin b144335721c69a37cde1652fc5ca1cc28a621c53:production
git push origin b144335721c69a37cde1652fc5ca1cc28a621c53:preview
```

## Release readiness (promoted tip)

- Tip: `a2cf83e5` (Merge PR #1214)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1214 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified

## Preview lane

| Check | Result |
| --- | --- |
| Push `preview` | `b1443357..a2cf83e5` |
| Railway api / admin / app-preview | SKIPPED (docs-only path; prior SUCCESS deploys unchanged) |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 |
| `GET https://preview.gogocash.co/` | 200 |

## Railway production

| Service | Status |
| --- | --- |
| `@gogocash/mobile` | SKIPPED (docs-only; still SUCCESS `5ea80ba4` @ `b1443357`) |
| `gogocash-api` / `gogocash-admin` / `mongo-backup` | SKIPPED |

## Live smoke (production)

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 |
| `GET https://app.gogocash.co/` | 200 |

## Note

Docs-only promote of #1211 promote evidence onto the lane tips. No product
runtime delta.
