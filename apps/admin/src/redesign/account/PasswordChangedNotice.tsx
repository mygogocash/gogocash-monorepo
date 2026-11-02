import Notice from "../ui/Notice";

/** The green line on sign-in after a password change (page 83 · 2D). */
export const PASSWORD_CHANGED_HREF = "/signin?passwordChanged=1";

export const PASSWORD_CHANGED_MESSAGE =
  "Your password was changed. Sign in with your new password.";

/**
 * Page 83, board 2D · Signed out after a password change (#4335). The
 * account page sends the admin to `/signin?passwordChanged=1`; the sign-in
 * page (#4333) shows this green line when that marker is present. The notice
 * lives here so both pages share one sentence.
 */
export default function PasswordChangedNotice() {
  return <Notice tone="confirmation">{PASSWORD_CHANGED_MESSAGE}</Notice>;
}
