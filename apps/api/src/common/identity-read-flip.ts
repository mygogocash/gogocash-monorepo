/**
 * `user_identities` READ canary — the switch that decides which store is
 * authoritative for MiniPay identity lookups (#1060 Phase 11).
 *
 * ## Why exact-string 'true'
 *
 * Same shape as {@link ./minipay-gate | assertMiniPayEnabled}: any other value
 * (`'True'`, `'1'`, `'yes'`, unset, missing) reads as OFF. The rule is boring
 * on purpose — a canary that quietly interprets `''` as "on" would let a
 * misconfigured Railway service silently flip the primary read path.
 *
 * ## Semantics
 *
 * When ON, MiniPay auth resolves the current owner of a wallet via
 * `UserIdentityService.findByProviderExternal('minipay', address)` FIRST,
 * then falls back to the synthetic `id_firebase = "minipay:<addr>"` lookup
 * on `User` if the identity row is missing. Writes stay dual: `User.address`
 * and `User.id_firebase` continue to be filled in so the fallback path keeps
 * working. See {@link file://../auth/auth.service.ts | signInMiniPaySiwe}.
 *
 * When OFF (the default), the legacy column-authoritative lookup runs and
 * `user_identities` is a passive mirror.
 *
 * ## Fast revert
 *
 * If the canary produces surprising resolution behavior in production, the
 * revert is: **unset the environment variable** (or set to any value other
 * than `'true'`) and restart the API. Because writes stay dual, the columns
 * are still in sync — no data reconciliation is needed on revert.
 */
export function isUserIdentitiesReadPrimary(
  raw: string | undefined = process.env.USER_IDENTITIES_READ_PRIMARY,
): boolean {
  return raw === 'true';
}
