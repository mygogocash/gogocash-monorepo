import type { SolanaAllowlistCluster } from './solana-allowlist-mode';
import { isStrictBase58 } from './solana-base58';

/**
 * #3123 — what the Solana admin routes need from the running rail: the cluster
 * (it alone decides the allowlist mode, contract v0 §7.6) and the rail's own
 * accounts a member wallet may never be (§7.1 step 6).
 *
 * Read per call, like the rail's switches, so an env change needs no restart
 * of this reader. Values are validated, never trimmed or case-folded, and
 * never logged. When the rail config module (#2985) lands, its typed config
 * becomes the provider behind this token, and the vault and vault token
 * account (PDA derivations) join `railAddresses`.
 */
export const SOLANA_ADMIN_RAIL_CONTEXT = 'SOLANA_ADMIN_RAIL_CONTEXT';

export interface SolanaAdminRailContext {
  /** `SOLANA_CLUSTER` when it is exactly a cluster key, otherwise null. */
  readonly cluster: SolanaAllowlistCluster | null;
  /** Configured rail accounts that pass the strict base58 check. */
  readonly railAddresses: readonly string[];
}

export type SolanaAdminRailContextReader = () => SolanaAdminRailContext;

/** §7.10 names of rail accounts a recipient must differ from. */
const RAIL_ADDRESS_NAMES = [
  'SOLANA_PROGRAM_ID',
  'SOLANA_USDC_MINT',
  'SOLANA_CLAIM_AUTHORITY_PUBKEY',
  'SOLANA_FEE_PAYER_PUBKEY',
] as const;

export function readSolanaAdminRailContext(
  env: NodeJS.ProcessEnv = process.env,
): SolanaAdminRailContext {
  const raw = env.SOLANA_CLUSTER;
  const cluster = raw === 'devnet' || raw === 'mainnet' ? raw : null;
  const railAddresses = RAIL_ADDRESS_NAMES.map((name) => env[name]).filter(
    (value): value is string => isStrictBase58(value, 32),
  );
  return { cluster, railAddresses };
}
