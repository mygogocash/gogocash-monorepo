/**
 * Crypto payout presentation on the Solana dApp Store builds (#2998).
 *
 * The dApp Store builds neither offer nor advertise the older EVM stablecoin
 * ("crypto") payout rail: no Crypto payout tab, no manual stablecoin withdraw
 * form, no Crypto Wallet shortcut and no payout line that names a crypto
 * wallet. This is presentation only. The API stays the enforcement point.
 *
 * Same idiom as `resolveSolanaWalletMode` / `getSolanaWalletMode` in
 * featureFlags.ts: the pure resolvers (`resolvePayoutMethodTabs`,
 * `presentedPayoutRails`, `legacyOnboardingCards`, `withoutCryptoPayoutMethods`
 * and `payoutCopyForBuild`) take `dappStore` as a REQUIRED input, so a new call
 * site cannot forget it. Only the thin getter below reads the native channel.
 *
 * Kept out of distributionChannel.ts on purpose: tests mock that module's
 * `readNativeUpdateChannel` export, and a getter living beside it would call
 * the unmocked local binding instead.
 */
import {
  isDappStoreUpdateChannel,
  readNativeUpdateChannel,
} from "@mobile/config/distributionChannel";

/** True on the `production-dappstore` and `dappstore-devnet` binaries. */
export function isDappStoreBuild(): boolean {
  return isDappStoreUpdateChannel(readNativeUpdateChannel());
}

/**
 * Copy that names the crypto payout rail, keyed by its English (the catalogue
 * key `tc()` resolves), mapped to the line a dApp Store build shows instead.
 * Every target needs th and vi overlay entries (dappstore-crypto-payouts.test.ts).
 */
export const DAPP_STORE_PAYOUT_COPY: Readonly<Record<string, string>> = {
  // The wallet's "Total withdrawn" hint (webWalletCashbackSummary).
  "Already sent to your bank or crypto wallet.":
    "Already sent to your payout account.",
};

/** The English line to hand `tc()`: the no-crypto variant on dApp Store builds. */
export function payoutCopyForBuild(
  english: string,
  input: { dappStore: boolean },
): string {
  if (!input.dappStore) return english;
  return DAPP_STORE_PAYOUT_COPY[english] ?? english;
}
