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
 *   account only when it is one of the kept account's own Firebase logins
 *   (not retired), or the kept account has none at all (a LINE, Telegram,
 *   MiniPay or email-code account with no linked login).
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

/**
 * The kept account's own Firebase logins (review round 3 R3-2). `has` is
 * whether it has any at all: its main login unless that is a stand-in (LINE,
 * Telegram, MiniPay, email code, erased), a linked password, Google or
 * Facebook login, retired or not. `accepted` is the ones a password sign-in
 * may still use: the same, minus the logins an email change retired (#3664).
 */
function keptFirebaseLogins(kept: {
  id_firebase?: unknown;
  id_password?: unknown;
  id_google?: unknown;
  id_facebook?: unknown;
  retired_password_uids?: unknown;
}): { has: boolean; accepted: Set<string> } {
  const retired = new Set(
    (Array.isArray(kept.retired_password_uids)
      ? kept.retired_password_uids
      : []
    ).map(text),
  );
  const main = text(kept.id_firebase);
  const logins = [
    main &&
    !isSyntheticFirebaseId(main) &&
    !main.startsWith('email_') &&
    !main.startsWith('deleted:')
      ? main
      : '',
    text(kept.id_password),
    text(kept.id_google),
    text(kept.id_facebook),
  ].filter(Boolean);
  return {
    has: logins.length > 0,
    accepted: new Set(logins.filter((uid) => !retired.has(uid))),
  };
}

export function forwardedLoginRefusal(
  kept: {
    verified_phone_e164?: unknown;
    id_firebase?: unknown;
    id_password?: unknown;
    id_google?: unknown;
    id_facebook?: unknown;
    retired_password_uids?: unknown;
  },
  login: { uid?: unknown; provider?: unknown; phoneNumber?: unknown },
): ForwardedLoginRefusal | null {
  if (phoneSignInNumberReplaced(kept, login.provider, login.phoneNumber)) {
    return 'phone_not_linked';
  }
  // Review round 3 R3-5: a non-phone login that carries a phone number is
  // a phone login someone added another method to (the app never makes one).
  // Forwarded, it opens the kept account only for the kept account's own
  // verified phone.
  const carried = text(login.phoneNumber);
  if (
    carried &&
    login.provider !== 'phone' &&
    login.provider !== 'custom' &&
    carried !== text(kept.verified_phone_e164)
  ) {
    return 'phone_not_linked';
  }
  if (login.provider === 'password') {
    const own = keptFirebaseLogins(kept);
    if (own.has && !own.accepted.has(text(login.uid))) {
      return 'email_not_linked';
    }
  }
  return null;
}
