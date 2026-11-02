import { currentPasswordLoginOf } from './retired-password-login';
import { phoneSignInNumberReplaced } from './replaced-phone-login';

/**
 * #4336 slice C, review round 1 F1 (founder, 1 Nov 2026, answer 1 A): a
 * Firebase login of a CLOSED (merged) account opens the KEPT account, so the
 * kept account's own sign-in checks apply to it, not only the closed
 * account's.
 *
 * Without this, a closed account's sign-in methods stayed a way into the kept
 * account for good. A carrier recycles the closed account's old phone number,
 * the next holder's phone sign-in returns the closed account's phone login,
 * every check on the closed account passes (its verified phone is still that
 * number), and the stranger lands in the kept account with the merged wallet.
 * The member could not remove the number: nobody holds a session for the
 * closed account, so its phone can never be changed.
 *
 * - Phone (#2816): a forwarded phone sign-in opens the kept account only
 *   when its number is the kept account's verified phone, or the kept
 *   account has none. Any other number gets the answer a number the account
 *   moved off gets.
 * - Email and password (#3664): a forwarded password sign-in opens the kept
 *   account only when it is the kept account's current password login, or
 *   the kept account has none. Any other password login gets the answer an
 *   address that is not on the account gets.
 *
 * Moving the closed account's phone onto the kept account (answer 1 B) was
 * not chosen. Other providers (Google, Facebook, custom tokens) are not
 * refused here.
 */
type ForwardedLoginRefusal = 'phone_not_linked' | 'email_not_linked';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function forwardedLoginRefusal(
  kept: {
    verified_phone_e164?: unknown;
    id_firebase?: unknown;
    id_password?: unknown;
    provider?: unknown;
    retired_password_uids?: unknown;
  },
  login: { uid?: unknown; provider?: unknown; phoneNumber?: unknown },
): ForwardedLoginRefusal | null {
  if (phoneSignInNumberReplaced(kept, login.provider, login.phoneNumber)) {
    return 'phone_not_linked';
  }
  if (login.provider === 'password') {
    const own = currentPasswordLoginOf(kept);
    if (own !== '' && own !== text(login.uid)) return 'email_not_linked';
  }
  return null;
}
