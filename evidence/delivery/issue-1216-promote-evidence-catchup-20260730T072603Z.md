# Promote main → preview → production — #1216 evidence catch-up

## Correlation

`production:f753e9ce8f230c3e938a67b7783481e8e7393927`

## Founder signal

Founder requested **Promote** (2026-07-30) after PR
[#1216](https://github.com/mygogocash/gogocash-monorepo/pull/1216) merged to
`main`. Docs-only tip catch-up so `preview` / `production` match `main`.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `f753e9ce` |
| `preview` | `f753e9ce` |
| `production` | `f753e9ce` |

Rollback tip (previous production / preview): `a2cf83e5`.

```bash
git push origin a2cf83e57f42f2ef1b3d8e860775ba9205bb9b9c:production
git push origin a2cf83e57f42f2ef1b3d8e860775ba9205bb9b9c:preview
```

## Release readiness (promoted tip)

- Tip: `f753e9ce` (Merge PR #1216)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1216 admin-author (`KunanonJ`)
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
