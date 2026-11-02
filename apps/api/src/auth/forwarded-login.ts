import { phoneSignInNumberReplaced } from './replaced-phone-login';
import { isSyntheticFirebaseId } from './social-link-policy';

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
 *   account only when it is one of the kept account's own Firebase logins,
 *   or the kept account has none (a LINE, Telegram or MiniPay account).
 *   Review round 2 R2-3: read from stable fields only, `id_password` and the
 *   main login `id_firebase` unless retired, never from `provider`, which
 *   every sign-in rewrites (a password sign-up whose last sign-in was Google
 *   reads `google.com`).
 *
 * Moving the closed account's phone onto the kept account (answer 1 B) was
 * not chosen. Other providers (Google, Facebook, custom tokens) are not
 * refused here.
 */
type ForwardedLoginRefusal = 'phone_not_linked' | 'email_not_linked';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The kept account's own Firebase logins a password could sign in with. */
function keptFirebaseLogins(kept: {
  id_firebase?: unknown;
  id_password?: unknown;
  retired_password_uids?: unknown;
}): Set<string> {
  const retired = new Set(
    (Array.isArray(kept.retired_password_uids)
      ? kept.retired_password_uids
      : []
    ).map(text),
  );
  const logins = new Set<string>();
  const linked = text(kept.id_password);
  if (linked) logins.add(linked);
  const main = text(kept.id_firebase);
  if (
    main &&
    !isSyntheticFirebaseId(main) &&
    !main.startsWith('email_') &&
    !main.startsWith('deleted:') &&
    !retired.has(main)
  ) {
    logins.add(main);
  }
  return logins;
}

export function forwardedLoginRefusal(
  kept: {
    verified_phone_e164?: unknown;
    id_firebase?: unknown;
    id_password?: unknown;
    retired_password_uids?: unknown;
  },
  login: { uid?: unknown; provider?: unknown; phoneNumber?: unknown },
): ForwardedLoginRefusal | null {
  if (phoneSignInNumberReplaced(kept, login.provider, login.phoneNumber)) {
    return 'phone_not_linked';
  }
  if (login.provider === 'password') {
    const own = keptFirebaseLogins(kept);
    if (own.size > 0 && !own.has(text(login.uid))) return 'email_not_linked';
  }
  return null;
}
