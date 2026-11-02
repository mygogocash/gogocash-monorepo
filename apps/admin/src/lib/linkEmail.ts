/**
 * The email in a reset or invite link, kept only when it is a plain address.
 *
 * Anyone can send an admin a crafted `/reset-password` or `/accept-invite`
 * link, and those pages print this value ("Set a new password for <email>.").
 * Unchecked, the link puts its own sentence on the genuine admin domain
 * (#5109). So the check is strict: printable ASCII in an address shape, at
 * most 254 characters. Spaces, Unicode blanks (U+2800, U+3164), zero-width
 * and bidi characters (U+200B, U+202E) and markup all fail, and the page then
 * shows its broken-link state before anything is sent.
 *
 * Shared by the classic forms (`components/auth`) and the redesign
 * (`redesign/auth`), like `safeCallbackUrl.ts`.
 */
const LINK_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const LINK_EMAIL_MAX_LENGTH = 254;

export function linkEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length > LINK_EMAIL_MAX_LENGTH) return null;
  return LINK_EMAIL.test(value) ? value : null;
}
