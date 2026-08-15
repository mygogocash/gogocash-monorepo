/**
 * Manual stablecoin payout registry (M1, SEA expansion).
 *
 * The `minipay_manual` lane — operator sends stablecoins from treasury, then
 * `mark-paid` with the tx hash — hardcoded CELO + {USDT, USDC, CUSD}. This
 * registry generalizes the allowlist so a market can settle on any chain the
 * withdraw-chain env registry can verify receipts for, without loosening the
 * trust model: an unlisted chain/asset pair is refused exactly like before.
 *
 * A chain is usable only when BOTH hold:
 *  1. it appears in MANUAL_STABLECOIN_CHAINS below (code-reviewed allowlist), and
 *  2. its `CHAIN_ID_WITHDRAW_<CHAIN>` env is configured — receipt verification
 *     needs the chain id, so a missing env fails closed.
 */

export type ManualStablecoinChain = {
  /** Uppercase chain key as stored on the withdraw record (`chain`). */
  chain: string;
  /** env key holding the numeric chain id used for receipt verification. */
  chainIdEnvKey: string;
  /** Payout assets the operator may settle in on this chain (uppercase). */
  currencies: readonly string[];
};

const MANUAL_STABLECOIN_CHAINS: readonly ManualStablecoinChain[] = [
  {
    chain: 'CELO',
    chainIdEnvKey: 'CHAIN_ID_WITHDRAW_CELO',
    currencies: ['USDT', 'USDC', 'CUSD'],
  },
  {
    chain: 'POLYGON',
    chainIdEnvKey: 'CHAIN_ID_WITHDRAW_POLYGON',
    currencies: ['USDT', 'USDC'],
  },
  {
    chain: 'BNB',
    chainIdEnvKey: 'CHAIN_ID_WITHDRAW_BNB',
    currencies: ['USDT', 'USDC'],
  },
] as const;

export type ResolvedManualPayoutChain = {
  chain: string;
  chainId: number;
  currencies: readonly string[];
};

/**
 * Pure allowlist lookup — no env requirement. Intake uses this for the
 * default chain (CELO keeps its pre-M1 semantics: requests reserve even in
 * environments without the chain id env; settlement re-verifies). Non-default
 * chains must pass the stricter `resolveManualPayoutChain` at intake.
 */
export function findManualStablecoinChain(
  chain: unknown,
): ManualStablecoinChain | null {
  const chainKey = String(chain ?? '')
    .trim()
    .toUpperCase();
  return (
    MANUAL_STABLECOIN_CHAINS.find(
      (candidate) => candidate.chain === chainKey,
    ) ?? null
  );
}

/**
 * Resolve a withdraw record's chain to a verified payout configuration.
 * Returns null — caller refuses settlement — when the chain is not in the
 * allowlist or its chain id env is absent/invalid.
 */
export function resolveManualPayoutChain(
  chain: unknown,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedManualPayoutChain | null {
  const chainKey = String(chain ?? '')
    .trim()
    .toUpperCase();
  const entry = MANUAL_STABLECOIN_CHAINS.find(
    (candidate) => candidate.chain === chainKey,
  );
  if (!entry) return null;
  const chainId = Number(env[entry.chainIdEnvKey]);
  if (!Number.isFinite(chainId) || chainId <= 0) return null;
  return { chain: entry.chain, chainId, currencies: entry.currencies };
}

/** Chains an intake request may target (allowlisted AND env-configured). */
export function configuredManualPayoutChains(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedManualPayoutChain[] {
  return MANUAL_STABLECOIN_CHAINS.map((entry) =>
    resolveManualPayoutChain(entry.chain, env),
  ).filter((entry): entry is ResolvedManualPayoutChain => entry !== null);
}
