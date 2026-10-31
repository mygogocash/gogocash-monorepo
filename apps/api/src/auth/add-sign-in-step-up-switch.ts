/**
 * #4417: only the literal `1` turns on the fresh proof before ANY sign-in
 * method is added (same idiom as PHONE_ADD_STEP_UP_ENABLED): linking Google
 * or Facebook, linking an email and password, and a first phone (which
 * PHONE_ADD_STEP_UP_ENABLED also gates). It also puts the email-change step 1
 * (#3664) under the same rule. Off by default: released app builds do not
 * send the proof yet.
 *
 * #4661: the manual MiniPay payout route reads the same switch. While it is
 * off, a payout to a wallet other than the account's MiniPay sign-in wallet
 * is refused; while it is on, such a payout needs a `payout_wallet` proof.
 */
export const ADD_SIGN_IN_STEP_UP_ENABLED_ENV = 'ADD_SIGN_IN_STEP_UP_ENABLED';

export function isAddSignInStepUpEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] === '1';
}
