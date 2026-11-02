# Admin Brands list (read-only)

Brands Management list (`/brands`) is a safe read-only smoke after sign-in.
Do **not** create, edit, or delete brands in a generic verify pass.

## Sub-features

- `brands-list-load` opens `/brands` while authenticated.
- `brands-list-visible` shows brands management chrome or empty state.

## How to get to it (user POV)

- Sign in, then open Brands from the sidebar / dock, or go to `/brands`.

## Driving it with Playwright

Preconditions:

- `admin-signin` PASS.
- This PR does not require brand mutations (those need their own recipe).

- **Open.** `page.goto('/brands')`; wait for network idle and visible brands UI
  text (e.g. /brand|offer|commission/i).
- **Proof.** Screenshot only — no Create / Save clicks in the default recipe.

## Gotchas

- Create brand and Top Brands save are higher blast radius; map them separately
  when a PR owns those flows.
- Mock-mode brand ids (`o1`) mean `NEXT_PUBLIC_API_URL` was unset — FAIL doctor
  posture and re-launch.
