/**
 * Display mask for an email address: `alice@example.com` -> `a***@example.com`.
 *
 * The domain is kept in full on purpose. A masked echo exists so the member can
 * spot their own typo ("@gmial.com") without the screen reading their whole
 * address out to whoever is looking over their shoulder — hiding the domain too
 * would defeat the only reason to echo anything.
 *
 * Anything without a local part (no `@`, or a leading `@`) has nothing to mask
 * safely, so it collapses to `****` rather than leaking a fragment.
 *
 * Extracted for #1865. Two byte-identical private copies still live in
 * CustomerAccountSettingsScreen and CustomerMyCashbackSignInScreen; folding them
 * onto this helper is follow-up work owned elsewhere.
 */
export function maskEmailForDisplay(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) {
    return "****";
  }
  return `${trimmed.slice(0, 1)}***${trimmed.slice(atIndex)}`;
}
