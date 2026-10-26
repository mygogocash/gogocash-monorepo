/**
 * The User fields a sign-in path finds a member by. Every other field (email,
 * provider, address, ...) is ignored: none of them signs anyone in.
 */
export interface SignInFields {
  id_firebase?: unknown;
  id_google?: unknown;
  id_facebook?: unknown;
  id_password?: unknown;
  verified_phone_e164?: unknown;
  id_line?: unknown;
  id_telegram?: unknown;
  mobile?: unknown;
}

/**
 * `id_firebase` values that stand in for an account which never signed in with
 * Firebase. `minipay:` is listed too, and counted by its own rule below.
 */
const STAND_IN_FIREBASE_PREFIXES = [
  'line_',
  'telegram_',
  'minipay:',
  'email_',
  'deleted:',
];

/** Sign-in fields that count on their own once they are non-blank. */
const SIGN_IN_ID_FIELDS = [
  'id_google',
  'id_facebook',
  'id_password',
  'verified_phone_e164',
  'id_line',
  'id_telegram',
] as const;

/** The legacy phone fallback: E.164, or a local number with a leading 0. */
const LEGACY_PHONE = /^(\+[1-9]\d{7,14}|0\d{8,9})$/;

/** The trimmed value when it is a non-empty string, otherwise ''. */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Whether a member can still sign in. A pure rule: the caller loads the live
 * `user_identities` rows, and `env` decides whether a MiniPay row counts.
 */
export function hasAnySignInMethod(
  user: SignInFields,
  liveIdentities: readonly { provider?: unknown }[],
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const firebaseId = text(user.id_firebase);
  if (
    firebaseId &&
    !STAND_IN_FIREBASE_PREFIXES.some((prefix) => firebaseId.startsWith(prefix))
  ) {
    return true;
  }
  if (SIGN_IN_ID_FIELDS.some((field) => text(user[field]) !== '')) {
    return true;
  }
  if (firebaseId.startsWith('minipay:')) {
    return true;
  }
  // A literal comparison, not isUserIdentitiesReadPrimary(): that helper's
  // default parameter would read process.env when this env lacks the key.
  if (
    env.USER_IDENTITIES_READ_PRIMARY === 'true' &&
    liveIdentities.some((row) => row.provider === 'minipay')
  ) {
    return true;
  }
  return LEGACY_PHONE.test(text(user.mobile));
}
