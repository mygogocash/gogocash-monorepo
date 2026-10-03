/**
 * Node/happy-dom stand-in for `@solana-mobile/mobile-wallet-adapter-protocol`
 * (root and `/encoding`). The real package calls
 * TurboModuleRegistry.getEnforcing('SolanaMobileWalletAdapter') when it is
 * evaluated, and only `src/solana/mobileWallet.android.ts` may import it,
 * lazily. Throw on evaluate so an accidental import in any suite fails loudly;
 * the Android client tests inject a fake SDK instead.
 */
throw new Error(
  "@solana-mobile/mobile-wallet-adapter-protocol must not be evaluated in tests",
);
