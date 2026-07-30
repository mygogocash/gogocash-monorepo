# #1124 — preview app-web digest pin + AASA live (20260730T012441Z)

## Pin

| Field | Value |
| --- | --- |
| Source SHA | `44a9c59bde0a7612465c4fa9754b2b5dd54f44a0` |
| Depot Images | SUCCESS (`nrj1130xwq` / attempt `mmx0tqg0xw`) |
| New digest | `sha256:18e7b1f997b267c1c923ae9efd71ea6aa7c9879d94b1f8ff4302b1722f736d97` |
| Previous Railway pin | `sha256:adfd256b6fc618f0cd042119063a32053d3061012bcb5532ff2db0533348c82a` |
| Railway service | `gogocash-app-preview` |
| Deploy | `3758e8b0-36fa-4c5c-a2e0-9ffdde0e5e0c` SUCCESS |

Rollback: re-pin source to previous digest `adfd256b…` and redeploy.

## Live preview probes

| Probe | Result |
| --- | --- |
| `https://preview.gogocash.co/` | HTTP 200 |
| `/.well-known/apple-app-site-association` | `content-type: application/json`, body fail-closed `details: []` |
| `/.well-known/assetlinks.json` | `[]` |
| `railway:lane-check:preview` with authorized digest | `registryCredentials=present` |

## Note on agent-preflight --live

`store-release:agent-preflight --live` still fails because it probes **production**
`https://app.gogocash.co/.well-known/apple-app-site-association` (SPA HTML until
production image cutover). Preview AASA is green via curl.
