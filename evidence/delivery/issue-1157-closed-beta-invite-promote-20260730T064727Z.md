# Promote main → preview → production — #1157 closed-beta invite send

## Correlation

`production:7e03bdd60666ca09574a2a7f146ea5d11953f33c`

## Founder signal

Founder requested **Promote** (2026-07-30) after PR
[#1212](https://github.com/mygogocash/gogocash-monorepo/pull/1212) merged to
`main`. Agent ran `promote:check` → `promote:preview` + push → preview soak →
`promote:production` + push.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `7e03bdd6` |
| `preview` | `7e03bdd6` |
| `production` | `7e03bdd6` |

Rollback tip (previous production / preview): `d808f53e`.

```bash
git push origin d808f53e24ff7b0327a6d6381edeadbe641e4e03:production
git push origin d808f53e24ff7b0327a6d6381edeadbe641e4e03:preview
```

## Release readiness (promoted tip)

- Tip: `7e03bdd6` (Merge PR #1212)
- `CI / CI gate` SUCCESS (admin-author waive while in_progress at first preview promote; green before production)
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1212 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified

## Preview lane

| Check | Result |
| --- | --- |
| Push `preview` | `d808f53e..7e03bdd6` |
| Railway `gogocash-api-preview` | SUCCESS `bbe9ab85-2a07-41a1-815f-4303e78747f1` |
| Railway `gogocash-admin-preview` | SKIPPED (path filter) |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 → `/signin` |

## Railway production (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `gogocash-api` | `6e2211ad-c1b0-4397-b90e-50f6248c7018` | SUCCESS | `7e03bdd6` |
| `gogocash-admin` | — | SKIPPED | path filter |
| `@gogocash/mobile` | — | SKIPPED | path filter |
| `mongo-backup` | — | SKIPPED | path filter |

## Live smoke (production)

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 → `/signin` |
| `GET https://app.gogocash.co/` | 200 |

## Product note

`POST /admin/closed-beta/invite` is live on production API. Do not send the
22-tester cohort until L0-01 Firebase + `production-closed` AAB + Play opt-in
URL exist. Dry-run first — see `docs/closed-beta-invite-email.md`.
