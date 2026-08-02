# Promote main → preview → production — #1203/#1204 partner tracking

## Correlation

`production:aa742cb0e24a5960ab77b2a1e94f7a2aa579fdce`

## Founder signal

Founder requested **promote** (2026-07-30) after PR
[#1208](https://github.com/mygogocash/gogocash-monorepo/pull/1208) merged to
`main`. Agent ran `promote:check` → `promote:preview` + push → preview soak →
`promote:production` + push.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `aa742cb0` |
| `preview` | `aa742cb0` |
| `production` | `aa742cb0` |

Rollback tip (previous production / preview): `6556ee58`.

```bash
git push origin 6556ee588f047141a2e06e250119cf98d880c77d:production
git push origin 6556ee588f047141a2e06e250119cf98d880c77d:preview
```

## Release readiness (promoted tip)

- Tip: `aa742cb0` (Merge PR #1208)
- `CI / CI gate` SUCCESS (admin-author waive while queued at first preview promote; green before production)
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1208 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified; service maps unique

## Preview lane

| Check | Result |
| --- | --- |
| Push `preview` | `6556ee58..aa742cb0` |
| Depot Images | SUCCESS |
| Pre-deploy verify | SUCCESS |
| Railway `gogocash-api-preview` | SUCCESS `b0bccf7d-50b2-451c-a2bf-829bdff63638` |
| Railway `gogocash-admin-preview` | SUCCESS `e2ed742c-445f-4b1c-9f56-44ea1d4922bb` |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 → `/signin` |

## Railway production (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `gogocash-api` | `766cc84a-dfe7-49f8-aab0-8e97616da495` | SUCCESS | `aa742cb0` |
| `gogocash-admin` | `6c244243-d344-48ce-9dbd-53f7fc6c9b24` | SUCCESS | `aa742cb0` |
| `@gogocash/mobile` | — | SKIPPED | path filter (no app delta) |
| `mongo-backup` | — | SKIPPED | path filter |

## Live smoke (production)

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 → `/signin` |
| `GET https://app.gogocash.co/` | 200 |

## Product note

Admin partner-info Affiliate tracking URL now persists; GoGoCash app link
regenerates on partner-info touch; product-type rows no longer duplicate the
brand tracking URL. Verify on live admin against a multi-rate brand (e.g. OPPO).
