/**
 * #9005: whether a withdrawal pays a bank account or a crypto wallet, read
 * from its stored `method`.
 *
 * - `bank_transfer` pays a bank account. PromptPay is stored as
 *   `bank_transfer` too, with a `bank_name` that starts with "PromptPay".
 * - `bank` is an older stored label for the same thing.
 * - A row with no method predates the field and was a bank transfer, as
 *   WithdrawDetail already reads it.
 * - Every other stored method pays a wallet: `minipay_manual`, `on_chain`,
 *   `on_chain_signature`, `solana_usdc`, `minipay_auto`, `crypto` and the
 *   older labels. `web3` is only the list filter's word for those methods,
 *   never a stored value, so a check for `web3` never matches a real row.
 */
export function paysBankAccount(method: string | null | undefined): boolean {
  const stored = method?.trim().toLowerCase() ?? "";
  return stored === "" || stored === "bank_transfer" || stored === "bank";
}
