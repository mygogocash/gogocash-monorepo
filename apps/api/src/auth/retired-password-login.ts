import { isSyntheticFirebaseId } from './social-link-policy';

/**
 * #3664: what an email change does with the password logins of the address
 * it replaces.
 *
 * After a change the member signs in with the new address and the same
 * password: `id_password` becomes the new address's Firebase login. The old
 * address's login stays at Google until something removes it, and while it
 * exists the old address and the old password still sign in there. This API
 * has no Firebase Admin credential (only the worker has one), so nothing at
 * Google is changed here.
 *
 * - `remove`: a login only `id_password` named. Nothing else signs in with
 *   it, so it is queued in `firebase_uids_pending_delete` and the nightly
 *   erasure run removes it at Google.
 * - `retire`: a login the account also signs in with another way: its main
 *   login (`id_firebase`, whatever `provider` says, because a password can
 *   share it; #4430) or a linked Google or Facebook login on the same
 *   Firebase uid. Removing it at Google would end those sign-ins too, so it
 *   stays there, and `retired_password_uids` makes this API refuse its
 *   password sign-ins.
 */
export type OldPasswordLogins = { remove: string[]; retire: string[] };

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** A uid that names a real login at Google: not a stand-in, not an erased marker. */
function isFirebaseLogin(uid: string): boolean {
  return (
    uid !== '' &&
    !isSyntheticFirebaseId(uid) &&
    !uid.startsWith('email_') &&
    !uid.startsWith('deleted:')
  );
}

/**
 * The account's password logins for the address being replaced, read from
 * the account as it is BEFORE the swap. The new address's login is never
 * listed.
 */
export function oldPasswordLoginsOf(
  user: {
    id_firebase?: unknown;
    id_google?: unknown;
    id_facebook?: unknown;
    id_password?: unknown;
    provider?: unknown;
  },
  newPasswordUid: string | undefined,
): OldPasswordLogins {
  const keep = text(newPasswordUid);
  const candidates = new Set<string>();
  const linked = text(user.id_password);
  if (linked) candidates.add(linked);
  // #4430 item 1: a sign-in that finds the account through its main login
  // (`id_firebase`) and is not a phone sign-in rewrites `provider` to its own
  // (signInFirebase), so 'password' there only says how the last such sign-in
  // went. A password sign-up whose last sign-in was Google reads 'google.com'
  // and its password still reaches the account through id_firebase, so the
  // main login is retired whatever `provider` says. Other sign-ins write
  // `provider` without going through it (a phone sign-in or a login linked
  // from Profile fills a blank one; MiniPay, LINE, Telegram and email code
  // never use id_firebase): see mainLoginHiddenByProvider, #5169. A row with
  // no provider at all is a legacy row no sign-in has touched since; the
  // admin save's last-sign-in guard counts its main login as a way in, so it
  // keeps the old answer.
  if (text(user.provider) !== '') {
    const registered = text(user.id_firebase);
    if (registered) candidates.add(registered);
  }
  const signsInAnotherWay = new Set(
    [user.id_firebase, user.id_google, user.id_facebook]
      .map((value) => text(value))
      .filter(Boolean),
  );
  const result: OldPasswordLogins = { remove: [], retire: [] };
  for (const uid of candidates) {
    if (uid === keep || !isFirebaseLogin(uid)) continue;
    if (signsInAnotherWay.has(uid)) result.retire.push(uid);
    else result.remove.push(uid);
  }
  return result;
}

/**
 * #5169: `provider` values that no sign-in through the main Firebase login
 * (`id_firebase`) writes. MiniPay, LINE, Telegram and email-code sign-ins find
 * an account some other way, so on an account that already had a Firebase
 * login they only fill a blank `provider` (MiniPay overwrote it until #5169).
 */
const PROVIDERS_OFF_THE_MAIN_LOGIN: ReadonlySet<string> = new Set([
  'minipay',
  'line',
  'telegram',
  'email',
]);

/**
 * #5169: whether the main login (`id_firebase`) may be a password login that
 * `provider` no longer says so. A real Firebase uid next to one of those
 * providers means the row had a Firebase login before that sign-in filled the
 * provider, and nothing says which kind it was. An email change retires that
 * login for password sign-ins, so a password sign-up would be left with no way
 * in unless it sets the new address's password: the member path asks for it,
 * as for provider 'password'.
 *
 * An account whose main login is a stand-in (`minipay:`, `line_`, `telegram_`,
 * `email_`, `deleted:`) was made by that sign-in and has no password to lose.
 */
export function mainLoginHiddenByProvider(
  user: { id_firebase?: unknown; provider?: unknown } | null | undefined,
): boolean {
  if (!user) return false;
  return (
    isFirebaseLogin(text(user.id_firebase)) &&
    PROVIDERS_OFF_THE_MAIN_LOGIN.has(text(user.provider).toLowerCase())
  );
}

/**
 * True when a Firebase sign-in is a password sign-in through a login this
 * account retired on an email change. A uid that is the account's current
 * password login (`id_password`) again is never refused, and sign-ins with
 * any other provider on the same uid are not touched.
 */
export function passwordSignInRetired(
  user:
    | { id_password?: unknown; retired_password_uids?: unknown }
    | null
    | undefined,
  uid: unknown,
  signInProvider: unknown,
): boolean {
  if (!user || signInProvider !== 'password') return false;
  const login = text(uid);
  if (!login || text(user.id_password) === login) return false;
  const retired = Array.isArray(user.retired_password_uids)
    ? user.retired_password_uids
    : [];
  return retired.some((value) => text(value) === login);
}

/**
 * #3664: the account's current password login, the uid an email-and-password
 * sign-in reaches it through: `id_password` when set, else a password
 * sign-up's main login (`id_firebase`) unless an email change retired it.
 * '' when there is none. Same rule as `isOwnFirebaseLogin(…, 'password', …)`.
 */
export function currentPasswordLoginOf(
  user:
    | {
        id_firebase?: unknown;
        id_password?: unknown;
        provider?: unknown;
        retired_password_uids?: unknown;
      }
    | null
    | undefined,
): string {
  if (!user) return '';
  const linked = text(user.id_password);
  if (linked) return linked;
  const main = text(user.id_firebase);
  if (!main || text(user.provider).toLowerCase() !== 'password') return '';
  return passwordSignInRetired(user, main, 'password') ? '' : main;
}
