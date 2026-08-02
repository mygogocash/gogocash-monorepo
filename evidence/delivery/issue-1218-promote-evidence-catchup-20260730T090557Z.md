# Promote main → preview → production — #1218 evidence catch-up

## Correlation

`production:c7835c6a8d60d4bc683705df53184c458d67ec27`

## Founder signal

Founder requested tip catch-up **commit+pr** (2026-07-30) after PR
[#1218](https://github.com/mygogocash/gogocash-monorepo/pull/1218) merged to
`main`. Docs-only so `preview` / `production` match `main`.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `c7835c6a` |
| `preview` | `c7835c6a` |
| `production` | `c7835c6a` |

Rollback tip (previous production / preview): `f753e9ce`.

```bash
git push origin f753e9ce8f230c3e938a67b7783481e8e7393927:production
git push origin f753e9ce8f230c3e938a67b7783481e8e7393927:preview
```

## Release readiness (promoted tip)

- Tip: `c7835c6a` (Merge PR #1218)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1218 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified

## Preview / production lanes

Railway api / admin / mobile / app-preview: SKIPPED (docs-only path; prior
SUCCESS deploys unchanged).

| Check | Result |
| --- | --- |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 |
| `GET https://preview.gogocash.co/` | 200 |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 |
| `GET https://app.gogocash.co/` | 200 |

## Note

Docs-only tip parity. No product runtime delta. Merging this evidence PR will
again advance `main` ahead of the lanes — skip Promote for docs-only evidence
if tip parity is not required.
