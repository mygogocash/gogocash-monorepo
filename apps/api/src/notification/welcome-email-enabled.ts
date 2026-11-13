/**
 * The switch for the welcome email (#5726 slice 5.6).
 *
 * Fail-CLOSED like `LINE_NOTIFY_ENABLED`: only the literal string `'1'` opens
 * it; unset, `0`, `true` and `' 1 '` keep it off, and it ships unset. Read on
 * every call, never at module load, so a change on Railway applies without a
 * deploy. Turning it off stops new welcome emails at once; nothing already sent
 * is touched, and the ledger rows stay, so switching it on again never sends a
 * second welcome to an account that already had one.
 *
 * Switching it on in production is the founder's go (card #5726).
 */
const WELCOME_EMAIL_ENABLED_ENV = 'WELCOME_EMAIL_ENABLED';

export function isWelcomeEmailEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[WELCOME_EMAIL_ENABLED_ENV] === '1';
}
