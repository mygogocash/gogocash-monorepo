# Admin Platform Dashboard

Platform Dashboard (`/dashboard`) is the primary operational entry — one click
from the sidebar. Smoke proof: the route loads authenticated chrome and
dashboard copy.

## Sub-features

- `dashboard-load` opens `/dashboard` after sign-in.
- `dashboard-chrome` shows shell navigation (sidebar / dock).

## How to get to it (user POV)

- Sign in, then open Platform Dashboard from the sidebar, or go to `/dashboard`.

## Driving it with Playwright

Preconditions:

- `admin-signin` PASS in this session (or re-run the sign-in helper).

- **Open.** `page.goto('/dashboard')` then wait for text matching
  `/dashboard|platform|statistics/i` (see `apps/admin/e2e/dashboard.spec.ts`).
- **Proof.** Screenshot `.verify-evidence/<branch>/screenshots/admin-dashboard.png`.

## Gotchas

- Stub: expand selectors as the dashboard headings change; keep the ADM-01
  regex in sync with `apps/admin/e2e/dashboard.spec.ts`.
