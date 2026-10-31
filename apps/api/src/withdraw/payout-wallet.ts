/**
 * #4655: the one wallet POST /withdraw/signature may authorize a payout to.
 *
 * A MiniPay sign-up proves its wallet with a SIWE signature, and the API then
 * stores `id_firebase = minipay:<wallet>` (AuthService.signInMiniPaySiwe).
 * Only that sign-up writes a `minipay:` value, and nothing writes one onto
 * an existing account. The writes that move it elsewhere (a Firebase uid,
 * or `deleted:<id>` at erasure) blank `address` in the same update.
 * The `address` column is only a mirror, and until #4655 any session could
 * write it (PUT /user/profile, PATCH /user/:id, the POST /auth/log-in body).
 * So the payout wallet is the sign-in wallet, and only while the column still
 * names it. A wallet linked from Profile proves that the person linking it
 * controls it, not that the account owner asked for it, so it is never a
 * payout wallet here.
 */
const MINIPAY_SIGN_IN_ID = /^minipay:(0x[0-9a-fA-F]{40})$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * The lowercase payout wallet of `user`, or null when the account does not
 * sign in with a MiniPay wallet or its stored `address` names another one.
 */
export function provenPayoutWallet(
  user: { id_firebase?: unknown; address?: unknown } | null | undefined,
): string | null {
  if (
    !user ||
    typeof user.id_firebase !== 'string' ||
    typeof user.address !== 'string'
  ) {
    return null;
  }
  const signIn = MINIPAY_SIGN_IN_ID.exec(user.id_firebase);
  if (!signIn || !EVM_ADDRESS.test(user.address)) return null;
  const wallet = signIn[1].toLowerCase();
  return user.address.toLowerCase() === wallet ? wallet : null;
}

/**
 * #4661: whether `user`'s main login is a MiniPay wallet (`id_firebase =
 * minipay:<wallet>`), whatever its stored `address` holds. Nothing writes a
 * `minipay:` value onto an existing account, so a session cannot add or
 * remove it. The manual MiniPay payout rule applies to these accounts.
 */
export function signsInWithMiniPayWallet(
  user: { id_firebase?: unknown; address?: unknown } | null | undefined,
): boolean {
  return (
    !!user &&
    typeof user.id_firebase === 'string' &&
    MINIPAY_SIGN_IN_ID.test(user.id_firebase)
  );
}
