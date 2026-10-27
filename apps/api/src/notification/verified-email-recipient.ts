/**
 * The one channel rule for an email notice to a member (#3473, founder option
 * B). A member can be emailed only when the account exists, the address is not
 * blank once trimmed, and the address is verified.
 *
 * Returns the trimmed address to send to, or null when the member has no email
 * channel. NotificationService uses it for every email, and the payout-details
 * expiry job uses it before it stamps, notices or ends a request, so the rule
 * exists once.
 */
export function verifiedEmailRecipient(
  user:
    | { email?: string | null; email_verified?: boolean | null }
    | null
    | undefined,
): string | null {
  if (!user) return null;
  const recipient = String(user.email ?? '').trim();
  if (!recipient || user.email_verified !== true) return null;
  return recipient;
}
