# GoGoCash verification map

Maintained source for proving user-facing behavior on the **local** stack.
Read this index, then the matching feature file. Expand stubs as routes drift;
do not invent journeys that skip auth or hit founder-locked money paths.

## Baseline preconditions

- `bash .cursor/cloud-start.sh` (or equivalent local Mongo rs0 + seed).
- API on `http://127.0.0.1:8080`, admin on `http://127.0.0.1:3000`.
- Admin `NEXT_PUBLIC_API_URL` points at the local API (not mock).
- Throwaway admin `admin@gogocash.co` / `1234` seeded.
- `node .cursor/skills/verify-gogocash/scripts/doctor.mjs` exits 0.
- Never drive a shared remote environment or prod.

## Driving conventions

- Start from a signed-out admin session unless the feature says otherwise.
- Prefer ARIA / labels / roles over CSS position.
- Capture screenshots under `.verify-evidence/<branch>/screenshots/`.
- Mutations need a second read-back view. Prefer read-only smoke first.
- Report unreachable paths with the unmet precondition — do not mark them verified via a different path.

## Features

| ID | File | Surface | Status |
| --- | --- | --- | --- |
| `admin-signin` | [admin-signin.md](./admin-signin.md) | Admin web | Seeded — primary proof |
| `admin-dashboard` | [admin-dashboard.md](./admin-dashboard.md) | Admin web | Stub |
| `admin-brands-list` | [admin-brands-list.md](./admin-brands-list.md) | Admin web | Stub (read-only) |
| `api-health` | [api-health.md](./api-health.md) | API curl | Stub |
| `app-web-home` | [app-web-home.md](./app-web-home.md) | Expo web :8081 | Stub (no auth) |

## Out of scope (for this map)

Withdraw, referral cash writes, Fee Structure mutations, admin delete, catalog
stock, programme hold, Impact mint until Active contracts exist — verify those
only inside a PR that owns the change, with founder review.
