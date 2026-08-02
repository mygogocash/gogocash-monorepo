# #1124 agent-checkable preflight — 2026-07-29T12:03:56Z

Source SHA at evidence time: `abdc00ef6a157ad1869300457876cc98c0179cfc`

Command:

```bash
npm run store-release:agent-preflight:live
```

Result: **PASS** (offline contracts + live public probes).

## Offline

| Check | Result |
| --- | --- |
| Play listing PNG dimensions (`apps/app/store/play/`) | ok |
| Committed `assetlinks.json` empty fail-closed array | ok |
| `LISTING.md` privacy URL → `https://gogocash.co/privacy-notice` | ok |
| EAS production env name checklist printed (12 names, no Sentry DSN) | ok |

## Live probes (HTTP, no credentials)

| URL | Result |
| --- | --- |
| `https://api.gogocash.co/health` | 200, `{"status":"ok"}` |
| `https://gogocash.co/privacy-policy` | 301 → `/privacy-notice`, 200 |
| `https://gogocash.co/privacy-notice` | 200 |
| `https://gogocash.co/term-of-use` | 200 |
| `https://gogocash.co/terms-of-service` | 200 |
| `https://app.gogocash.co/account-deletion` | 200 |
| `https://app.gogocash.co/privacy-notice` | 200 |
| `https://app.gogocash.co/term-of-use` | 200 |
| `https://app.gogocash.co/terms-of-service` | 200 |
| `https://app.gogocash.co/.well-known/assetlinks.json` | 200, `[]` |

## Explicitly not claimed

- Production native Firebase file secrets / fingerprints
- Play Console app, closed track, tester clock
- Apple credentials / ASC app
- Physical-device OTP / PostHog consent evidence
- Store listing live URLs
- Exact Railway deployment SHA (health only)

Those remain founder/human gates in `docs/store-release-checklist.md`.
