# Admin sign-in

An operator reaches the admin shell by signing in with local credentials against
the real API (not mock). Success lands on Platform Dashboard or Brands.

## Sub-features

- `signin-form` shows email + password fields on `/signin`.
- `signin-submit` authenticates the throwaway local admin.
- `signin-land` reaches `/dashboard` or `/brands` with admin chrome visible.

## How to get to it (user POV)

- Open `http://127.0.0.1:3000/signin` (or `/` while signed out).
- Enter the seeded throwaway admin email and password, then Sign in.

## Driving it with Playwright

Preconditions:

- Doctor PASS.
- Throwaway admin seeded (`admin@gogocash.co` / `1234`).
- Admin not already signed in for this browser context (fresh context).

- **Open form.** Go to `http://localhost:3000/signin`. Prefer
  `#admin-signin-email` / `#admin-signin-password` with
  `pressSequentially` (controlled React inputs).
- **Submit.** Click `getByRole('button', { name: /^sign in$/i })`.
- **Land.** Wait for URL matching `/dashboard` or `/brands` (≤45s).
- **Proof.** Screenshot the landed page with admin chrome visible; write
  `verdict.md`. Helper:

```bash
node .cursor/skills/verify-gogocash/scripts/drive-admin-signin.mjs
```

## Gotchas

- Without `NEXT_PUBLIC_API_URL`, admin uses `/api/mock` — proof against mock is
  invalid for API-backed changes.
- Rate-limit (429) on `/admin/login` can appear after many attempts; wait or
  use a fresh browser context; do not rotate real credentials.
- Prefer `localhost` over `127.0.0.1` so cookies match `NEXTAUTH_URL`.
- Playwright `fill()` alone can leave React state empty on these inputs —
  use `pressSequentially` (the drive helper does).
