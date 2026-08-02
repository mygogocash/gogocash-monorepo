# #1124 — promote preview (20260729T152129Z)

## Action

Founder chose Option B. Agent ran:

```bash
npm run promote:preview          # local ff-only
git push origin preview          # publish
```

| Ref | Before | After |
| --- | --- | --- |
| `origin/preview` | `bfb42592` | `3d8fed27` |
| `origin/main` | `3d8fed27` | `3d8fed27` (unchanged) |

Rollback: `git push origin bfb42592:preview` (ff-only reverse is not possible — would need force; prefer forward-fix instead).

## Railway preview (post-push)

| Service | Latest status | Identity |
| --- | --- | --- |
| `gogocash-api-preview` | SUCCESS | commit `3d8fed27` |
| `gogocash-admin-preview` | SUCCESS | commit `3d8fed27` |
| `gogocash-app-preview` | SUCCESS (stale image) | digest `adfd256b…` from 13:38 UTC — **not** updated by branch promote |

## Depot Images

Push to `preview` triggered **Images (Depot → GHCR) / Candidate · scan · promote digest** → **FAILURE**.

- Depot job: https://depot.dev/orgs/rf185j2sr5/workflows/s29xgbkd4l?job=927m8qvp6n
- Agent VM has no `depot login` / no Depot dashboard session; failure step text not retrieved.

Until Images goes green and `gogocash-app-preview` is re-pinned to the new digest, live AASA stays SPA HTML.
