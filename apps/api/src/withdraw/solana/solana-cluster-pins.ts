/**
 * Per-cluster pins of the Solana payout contract v0 (§2.1, §2.3, §2.4, §4.4).
 *
 * Interim: A0 (#2984) replaces this module with the vendored, tag-verified
 * `release/manifest.json`, and every reader switches to it. Until then these
 * are the frozen v0 values, copied by hand and checked by
 * `solana-keys.spec.ts`. v0 pins the devnet placeholder program id, which has
 * no key and no deployed account, and no mainnet id at all, so a v0 rail can
 * never pass the executable-program check and can never send.
 */

export const SOLANA_CLUSTERS = ['devnet', 'mainnet'] as const;
export type SolanaCluster = (typeof SOLANA_CLUSTERS)[number];

export interface SolanaClusterPin {
  /** `getGenesisHash` of the cluster: the identity check (§2.1). */
  readonly genesisHash: string;
  /** Classic SPL Token USDC mint (§2.3). */
  readonly usdcMint: string;
  /** `release/manifest.json.programIds[cluster]`; null = cluster unavailable. */
  readonly programId: string | null;
}

export const SOLANA_CLUSTER_PINS: Readonly<
  Record<SolanaCluster, SolanaClusterPin>
> = {
  devnet: {
    genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    usdcMint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    // Placeholder, base58(sha256("gogocash_cashback placeholder program id v0")).
    programId: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
  },
  mainnet: {
    genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    programId: null,
  },
};

/** BPF Loader Upgradeable (loader-v3), the required program owner (§2.4). */
export const BPF_LOADER_UPGRADEABLE_ID =
  'BPFLoaderUpgradeab1e11111111111111111111111';

/**
 * §4.4 SIWS rows. `preview` and local use `staging`; `production` uses
 * `production` (§7.7).
 */
export const SOLANA_SIWS_PINS = {
  staging: {
    domain: 'app-staging.gogocash.co',
    uri: 'https://app-staging.gogocash.co',
  },
  production: {
    domain: 'app.gogocash.co',
    uri: 'https://app.gogocash.co',
  },
} as const;
