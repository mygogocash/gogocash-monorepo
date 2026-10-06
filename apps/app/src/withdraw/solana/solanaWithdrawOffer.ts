import type { SolanaWalletMode } from "@mobile/config/featureFlags";
import { mobileWalletIdentity } from "@mobile/solana/mobileWallet.nativeFactory";

import type { SolanaWithdrawConfig } from "./solanaWithdrawApi";

/**
 * Whether WithdrawMethodField may offer "Solana wallet (USDC)" (#2997). Fail
 * closed on every input:
 * - the build ceiling `getSolanaWalletMode()` is "enabled" (B1);
 * - the MWA module is present on this binary (B2 `isAvailable()`);
 * - GET /withdraw/solana/config is enabled for this build's cluster, and its
 *   SIWS URI string-equals the identity URI the app passes to MWA, with the
 *   SIWS domain equal to that URI's host (contract v0 §10.1). A devnet build
 *   pointed at production, or the reverse, never reaches a wallet prompt.
 */
export function resolveSolanaWithdrawOffer(input: {
  mode: SolanaWalletMode;
  walletAvailable: boolean;
  buildCluster: string | undefined;
  config: SolanaWithdrawConfig | null;
}): boolean {
  const { mode, walletAvailable, buildCluster, config } = input;
  if (mode !== "enabled" || !walletAvailable || !config?.enabled) return false;
  if (buildCluster !== "devnet" && buildCluster !== "mainnet") return false;
  const identityUri = mobileWalletIdentity(buildCluster).uri;
  return (
    config.cluster === buildCluster &&
    config.siws_uri === identityUri &&
    config.siws_domain === identityUri.replace(/^https:\/\//, "")
  );
}
