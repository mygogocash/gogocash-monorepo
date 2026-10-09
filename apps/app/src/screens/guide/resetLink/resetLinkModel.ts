/**
 * The page a reset email's button opens (owner picked A, 2026-10-09; canvas
 * "ลิงก์ตั้งรหัสผ่านใหม่ · แบบใหม่"). Firebase sends the member to the action
 * URL with `?mode=resetPassword&oobCode=…`; the rules for reading it live here.
 */

/** Firebase's own minimum (as the change-password page). */
export const MIN_PASSWORD_LENGTH = 6;

/** The code of a password-reset link, or null for any other kind of link. */
export function readResetLink(params: {
  mode?: unknown;
  oobCode?: unknown;
}): string | null {
  if (params.mode !== "resetPassword") return null;
  return typeof params.oobCode === "string" && params.oobCode.length > 0
    ? params.oobCode
    : null;
}

const DEAD_LINK_CODES = new Set([
  "auth/expired-action-code",
  "auth/invalid-action-code",
  "auth/user-disabled",
  "auth/user-not-found",
]);

/** The link can never work again: the member needs a new one. */
export function isDeadLinkError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && DEAD_LINK_CODES.has(code);
}

export function isLongEnough(password: string): boolean {
  return password.length >= MIN_PASSWORD_LENGTH;
}

/**
 * Local demo builds have no real sign-in (as the code step's 123456): any code
 * opens the page for this address, and this code shows the old-link page.
 */
export const DEMO_RESET_EMAIL = "member@example.com";
export const DEMO_DEAD_CODE = "expired";
