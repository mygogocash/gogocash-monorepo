# FrameProfileMenu

The account button at the end of the admin frame's top bar, and the menu it opens: the admin's name and email, then four entries.

## When to use

- In the frame's top bar, after the search box. It is the only account control the frame draws.
- Not for page actions. The menu holds the account entries and sign out, nothing else.

## What you provide

- Nothing. The button reads the signed-in admin from the session. It shows two initials ("AD" for Admin, "SJ" for Somchai Jaidee) and the menu shows the admin's name and email.

## Anatomy and sizes

- Button: 36 × 36, `radius-pill`, `ink` fill, `surface` text (12/16, 700). It sits in the top bar's row, 12px after the search box.
- Menu: 260px wide, opened 8px below the button and aligned to its right edge. `radius-xl`, 1px `line` border, `surface` fill, the panel shadow, 8px padding.
- Top to bottom in the menu:
  - The admin's name (`body`, 700) and email (`caption`, `ink-muted`), each on one truncated line.
  - A hairline, then the entries in this order: Admin guide (`/support`), Profile (`/profile`), Account settings (`/account-settings`). Each is `body` in `ink`, 7px 8px padding, `radius-md`.
  - When sign-out fails, a `caption` line in `danger` with `role="alert"`.
  - Sign out, as the last row, in the same style as the entries.

## States

- Closed: the button alone, `aria-expanded="false"`.
- Open: the menu shows, `aria-expanded="true"`.
- Signing out: the Sign out row reads "Signing out…" and is disabled.
- Sign-out not confirmed: the alert reads "Sign-out could not be confirmed. Your session is still active; try again." Nothing signs out.

## Do / Don't

- Do keep the entries in this order: Admin guide, Profile, Account settings, Sign out.
- Do close the menu on Escape and return focus to the button, on a press outside the menu, and after following an entry.
- Don't add a theme switch. Light and dark are chosen on Account settings and on the sign-in page (pages 83 and 81); the frame follows the choice (D2, #4358).
- Don't add entries beyond these four without a new decision on page 80 · 1D.

## Source

- Page 80 · 1D (owner, 28 Oct 2026), #4335, #4354.
- `apps/admin/src/redesign/frame/FrameProfileMenu.tsx`: the button and menu. Sign out uses the classic header's transport-aware sign-out (`performAdminSignOut`).
