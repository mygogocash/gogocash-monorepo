# FrameProfileMenu

The account button at the end of the admin frame's top bar, and the menu it opens: the admin's name and email, then four entries.

## When to use

- In the frame's top bar, after the search box. It is the only account control the frame draws.
- Not for page actions. The menu holds the account entries and sign out, nothing else.

## What you provide

- Nothing. The button reads the signed-in admin from the session. It shows two initials ("AD" for Admin, "SJ" for Somchai Jaidee) and the menu shows the admin's name and email.

## Anatomy and sizes

- Button: 36 × 36, `radius-pill`, `ink` fill, `surface` text (12/16, 700). It sits in the top bar's row, 12px after the search box. Below 640px it is 44 × 44, beside the 44px search icon, since it is a phone's only way to Sign out (#5707).
- Menu: 260px wide, opened 8px below the button and aligned to its right edge. `radius-xl`, 1px `line` border, `surface` fill, the panel shadow, 8px padding.
- Top to bottom in the menu:
  - The admin's name (`body`, 700) and email (`caption`, `ink-muted`), each on one truncated line.
  - A hairline, then the entries in this order: Admin guide (`/support`), Profile (`/profile`), Account settings (`/account-settings`). Each is `body` in `ink`, 7px 8px padding, `radius-md`.
  - Below 768px, for a role whose phone dock has no More (five sections or fewer), the day and night switch as a 44px row above Sign out (#5705 S5b). From 768px the rail carries it.
  - When sign-out fails, a `caption` line in `danger` with `role="alert"`.
  - Sign out, as the last row, in the same style as the entries.

## Phones (#5707)

- Below 640px the menu is the kit Dialog's bottom sheet, titled "Account", not the popover: the 260px popover hung from the button's right edge and opened mostly off a 360px screen. The sheet draws the same body with 44px rows, keeps focus inside, and Escape, Close or the scrim return focus to the button. The button's `aria-controls` names the sheet's body while it is open.
- From 640px nothing changes.

## States

- Closed: the button alone, `aria-expanded="false"`.
- Open: the menu shows, `aria-expanded="true"`.
- Signing out: the Sign out row reads "Signing out…" and is disabled.
- Sign-out not confirmed: the alert reads "Sign-out could not be confirmed. Your session is still active; try again." Nothing signs out.

## Do / Don't

- Do keep the entries in this order: Admin guide, Profile, Account settings, Sign out.
- Do close the menu on Escape and return focus to the button, on a press outside the menu, and after following an entry.
- Don't add a theme switch beyond the phone row above. Light and dark are chosen with the frame's own switch (the rail; the phone dock's More sheet), on Account settings and on the sign-in page (pages 83 and 81); the frame follows the choice (D2, #4358; #5705 S5b).
- Don't add entries beyond these four without a new decision on page 80 · 1D.

## Source

- Page 80 · 1D (owner, 28 Oct 2026), #4335, #4354.
- `apps/admin/src/redesign/frame/FrameProfileMenu.tsx`: the button and menu. Sign out uses the classic header's transport-aware sign-out (`performAdminSignOut`).
