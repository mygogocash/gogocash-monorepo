# Promote main → preview → production — #1211 MyCashback responsive

## Correlation

`production:b144335721c69a37cde1652fc5ca1cc28a621c53`

## Founder signal

Founder requested **Promote** (2026-07-30) after PR
[#1211](https://github.com/mygogocash/gogocash-monorepo/pull/1211) merged to
`main`. Agent ran `promote:check` → `promote:preview` + push → preview soak →
`promote:production` + push.

## Git tips after push

| Branch | SHA |
| --- | --- |
| `main` | `b1443357` |
| `preview` | `b1443357` |
| `production` | `b1443357` |

Rollback tip (previous production / preview): `7e03bdd6`.

```bash
git push origin 7e03bdd60666ca09574a2a7f146ea5d11953f33c:production
git push origin 7e03bdd60666ca09574a2a7f146ea5d11953f33c:preview
```

## Release readiness (promoted tip)

- Tip: `b1443357` (Merge PR #1211)
- `CI / CI gate` SUCCESS
- `DevSecOps / Release readiness · DevSecOps` SUCCESS
- Trusted review: PR #1211 admin-author (`KunanonJ`)
- `npm run railway:lane-check:all` → production + preview trigger contracts verified

## Preview lane

| Check | Result |
| --- | --- |
| Push `preview` | `7e03bdd6..b1443357` |
| Depot Images | SUCCESS |
| Pre-deploy verify | SUCCESS |
| Railway `gogocash-api-preview` | SKIPPED (path filter; still SUCCESS `bbe9ab85` @ `7e03bdd6`) |
| Railway `gogocash-admin-preview` | SKIPPED (path filter; still SUCCESS `e2ed742c` @ `aa742cb0`) |
| `GET https://api-preview.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin-preview.gogocash.co/` | 307 → `/signin` |
| `GET https://preview.gogocash.co/` | 200 (digest-pinned GHCR image; not auto-repinned this promote) |

## Railway production (exact-SHA)

| Service | Deployment ID | Status | Commit |
| --- | --- | --- | --- |
| `@gogocash/mobile` | `5ea80ba4-f6f6-41a9-bb4e-8cef660526c2` | SUCCESS | `b1443357` |
| `gogocash-api` | — | SKIPPED | path filter; still SUCCESS `6e2211ad` @ `7e03bdd6` |
| `gogocash-admin` | — | SKIPPED | path filter; still SUCCESS `6c244243` @ `aa742cb0` |
| `mongo-backup` | — | SKIPPED | path filter |

## Live smoke (production)

| Check | Result |
| --- | --- |
| `GET https://api.gogocash.co/health` | 200 `{"status":"ok"}` |
| `GET https://admin.gogocash.co/` | 307 |
| `GET https://app.gogocash.co/` | 200 |

## Product note

MyCashback responsive layout + withdrawal clarity (#1207 / #1209) is
**customer-app only** (`apps/app`). Production web (`app.gogocash.co`) picked it
up via `@gogocash/mobile` SUCCESS. Native store clients need an Expo OTA (or
next EAS) if they are not on the web export. Preview web stays on the pinned
GHCR digest until an explicit image cutover.
