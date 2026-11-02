/**
 * #2816: a phone sign-in proves only the number it signed in with.
 *
 * Firebase keeps one login per phone number. A member who signed up by phone
 * keeps that login as `id_firebase` after verifying a new number in Profile,
 * and the login still holds the OLD number at Google: this API has no Firebase
 * Admin credential, so nothing here changes it. When the carrier gives the old
 * number to someone else, their phone sign-in returns that same login, and
 * `id_firebase` resolves the previous owner's account.
 *
 * The account's verified phone (`verified_phone_e164`) is the number it holds
 * now. A phone sign-in with any other number is refused, the same way as a
 * number that is on no account. An account with no verified phone on file has
 * nothing to compare, so its phone sign-ins keep today's path (the sign-in
 * records the number as verified).
 */

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * True when a Firebase phone sign-in carries a number that is not the
 * account's verified phone. Any other provider, a token without a number and
 * an account without a verified phone are never refused here.
 */
export function phoneSignInNumberReplaced(
  user: { verified_phone_e164?: unknown } | null | undefined,
  signInProvider: unknown,
  phoneNumber: unknown,
): boolean {
  if (!user || signInProvider !== 'phone') return false;
  const signedIn = text(phoneNumber);
  const current = text(user.verified_phone_e164);
  if (!signedIn || !current) return false;
  return signedIn !== current;
}

/**
 * #2816: true when a phone sign-up's own login (its `id_firebase`) arrives
 * through any sign-in method other than phone.
 *
 * The app never adds a password, Google or Facebook login to a phone login.
 * Whoever still holds a Firebase session for a recycled number's old login
 * can add one through Firebase's own API, with no SMS, and every sign-in
 * through it carries a fresh `auth_time`. Custom tokens are minted only with
 * the service account (the QA login check uses one), so they are not refused.
 */
export function phoneSignUpLoginWithOtherProvider(
  user: { id_firebase?: unknown; provider?: unknown } | null | undefined,
  uid: unknown,
  signInProvider: unknown,
): boolean {
  if (!user || signInProvider === 'phone' || signInProvider === 'custom') {
    return false;
  }
  const login = text(uid);
  return (
    login !== '' &&
    text(user.id_firebase) === login &&
    text(user.provider).toLowerCase() === 'phone'
  );
}

/**
 * #2816: true when a sign-in that is not a phone sign-in comes from a login
 * that holds a phone number. The app never creates such a login: its
 * password and social logins are separate Firebase users with no number.
 */
export function otherProviderOnPhoneLogin(
  signInProvider: unknown,
  phoneNumber: unknown,
): boolean {
  if (signInProvider === 'phone' || signInProvider === 'custom') return false;
  return text(phoneNumber) !== '';
}
