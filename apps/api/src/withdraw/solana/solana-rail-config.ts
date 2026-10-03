import { isLegacyCronEnabled } from '../../common/legacy-cron-gate';
import { decodeStrictBase58, encodeBase58 } from './solana-base58';
import {
  SOLANA_CLUSTER_PINS,
  SOLANA_CLUSTERS,
  type SolanaCluster,
} from './solana-cluster-pins';
import { expectedSiwsPins } from './solana-env-attestation';
import { deriveVaultAddress, ed25519PublicKeyFromSeed } from './solana-keys';

/**
 * Typed configuration of the Solana withdraw rail (contract v0 §7.5, §7.10).
 *
 * Off by default. With no SOLANA_* variable set this resolves to a disabled,
 * incomplete config and nothing else: no network, no database, no throw.
 *
 * Every value is validated strictly. A missing or malformed value is reported
 * by its variable NAME in `incomplete`, never by its value, and a malformed
 * value never falls back to its default: a typo'd money limit is a broken
 * config, not a quiet return to the stock number. Base58 keys go through the
 * §5.4 strict decoder untrimmed; amounts are decimal strings parsed to bigint.
 *
 * Secrets: `SOLANA_RPC_URL` is checked for shape and not kept here (the RPC
 * client reads it when it is built). The two keypairs are read only in the
 * process that owns the crons (`isLegacyCronEnabled`, the same split as the
 * scheduler-ownership boot line): the web service never touches them. They are
 * decoded only to derive `signer` and are zeroed afterwards.
 */

/** Every §7.10 name, in contract order. */
export const SOLANA_RAIL_CONFIG_NAMES = [
  'SOLANA_WITHDRAW_ENABLED',
  'SOLANA_WITHDRAW_REQUESTS_ENABLED',
  'SOLANA_WITHDRAW_SENDER_ENABLED',
  'SOLANA_WITHDRAW_RECONCILER_ENABLED',
  'SOLANA_CLUSTER',
  'SOLANA_PROGRAM_ID',
  'SOLANA_USDC_MINT',
  'SOLANA_CLAIM_AUTHORITY_PUBKEY',
  'SOLANA_FEE_PAYER_PUBKEY',
  'SOLANA_SIWS_DOMAIN',
  'SOLANA_SIWS_URI',
  'SOLANA_PROGRAM_UPGRADE_AUTHORITY',
  'SOLANA_PROGRAM_DEPLOY_SLOT',
  'SOLANA_RPC_URL',
  'SOLANA_RPC_PROVIDER_LABEL',
  'SOLANA_CLAIM_AUTHORITY_KEYPAIR',
  'SOLANA_FEE_PAYER_KEYPAIR',
  'SOLANA_WITHDRAW_PILOT_APPROVED',
  'SOLANA_WITHDRAW_LOCAL_DEVNET',
  'SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC',
  'SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC',
  'SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY',
  'SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY',
  'SOLANA_WITHDRAW_FEE_FLOOR_MINOR',
  'SOLANA_WITHDRAW_ATA_FEE_MINOR',
  'SOLANA_WITHDRAW_FX_SPREAD_BPS',
  'SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS',
  'SOLANA_WITHDRAW_FX_MIN_E8',
  'SOLANA_WITHDRAW_FX_MAX_E8',
  'SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS',
  'SOLANA_WITHDRAW_VAULT_LOW_ATOMIC',
  'SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS',
] as const;

export type SolanaRailConfigName = (typeof SOLANA_RAIL_CONFIG_NAMES)[number];

/**
 * Master switch. OPT-IN: only the literal `'true'` enables, the inverse of
 * `WITHDRAWALS_ENABLED`, so a dropped or typo'd variable can never start
 * moving money (D-A4). Read per call, like the withdraw-gate switches.
 */
export function isSolanaWithdrawEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.SOLANA_WITHDRAW_ENABLED === 'true';
}

/** Challenges and submits. Opt-out (only `'false'`), layered under the master. */
export function isSolanaWithdrawRequestsEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    isSolanaWithdrawEnabled(env) &&
    env.SOLANA_WITHDRAW_REQUESTS_ENABLED !== 'false'
  );
}

/** New attempts AND rebroadcasts. Opt-out, layered under the master. */
export function isSolanaWithdrawSenderEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    isSolanaWithdrawEnabled(env) &&
    env.SOLANA_WITHDRAW_SENDER_ENABLED !== 'false'
  );
}

/**
 * Reconciler and watcher ticks: the observation-only brake. Opt-out and
 * deliberately NOT under the master: an onchain receipt is a fact, so the
 * reconciler keeps recording while the rail is braked or halted (§7.5).
 */
export function isSolanaWithdrawReconcilerEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.SOLANA_WITHDRAW_RECONCILER_ENABLED !== 'false';
}

export type SolanaSignerState = 'present' | 'absent' | 'mismatch';

export interface SolanaRailBrakes {
  /** Each switch by its own idiom, before any layering. */
  readonly enabled: boolean;
  readonly requests: boolean;
  readonly sender: boolean;
  readonly reconciler: boolean;
}

export interface SolanaRailConfig {
  readonly brakes: SolanaRailBrakes;
  readonly cluster: SolanaCluster | null;
  readonly programId: string | null;
  readonly usdcMint: string | null;
  readonly claimAuthority: string | null;
  readonly feePayer: string | null;
  readonly upgradeAuthority: string | null;
  readonly deploySlot: bigint | null;
  readonly siwsDomain: string | null;
  readonly siwsUri: string | null;
  readonly rpcProviderLabel: string | null;
  readonly minPayoutAtomic: bigint | null;
  readonly maxPayoutAtomic: bigint | null;
  readonly maxClaimsPerDay: number | null;
  readonly maxAtomicPerDay: bigint | null;
  readonly feeFloorMinor: bigint | null;
  readonly ataFeeMinor: bigint | null;
  readonly fxSpreadBps: number | null;
  readonly fxMaxAgeSeconds: number | null;
  readonly fxMinE8: bigint | null;
  readonly fxMaxE8: bigint | null;
  readonly priorityFeeCapMicrolamports: bigint | null;
  readonly vaultLowAtomic: bigint | null;
  readonly feePayerMinLamports: bigint | null;
  /** Vault PDA `["vault", mint]` of the pinned program and mint, else null. */
  readonly vault: string | null;
  /** Whether this process owns the crons, and so may load the keypairs. */
  readonly cronOwner: boolean;
  readonly signer: SolanaSignerState;
  /** Names of missing or malformed values, in §7.10 order. Never values. */
  readonly incomplete: readonly SolanaRailConfigName[];
}

const U64_MAX = 2n ** 64n - 1n;
const ATOMIC = /^(0|[1-9][0-9]{0,19})$/;
const SMALL_INTEGER = /^(0|[1-9][0-9]{0,8})$/;
const PROVIDER_LABEL = /^[A-Za-z0-9._-]{1,64}$/;

export function loadSolanaRailConfig(
  env: NodeJS.ProcessEnv = process.env,
): SolanaRailConfig {
  const incomplete: SolanaRailConfigName[] = [];
  const flag = (name: SolanaRailConfigName) => {
    if (!incomplete.includes(name)) incomplete.push(name);
  };
  /** Blank counts as unset: the templates carry every name as `NAME=`. */
  const raw = (name: SolanaRailConfigName): string | undefined => {
    const value = env[name];
    return value === undefined || value === '' ? undefined : value;
  };

  const required = <T>(
    name: SolanaRailConfigName,
    parse: (value: string) => T | null,
  ): T | null => {
    const value = raw(name);
    const parsed = value === undefined ? null : parse(value);
    if (parsed === null) flag(name);
    return parsed;
  };
  const withDefault = <T>(
    name: SolanaRailConfigName,
    fallback: T,
    parse: (value: string) => T | null,
  ): T | null => {
    const value = raw(name);
    if (value === undefined) return fallback;
    const parsed = parse(value);
    if (parsed === null) flag(name);
    return parsed;
  };

  const pubkey = (value: string) =>
    decodeStrictBase58(value, 32) ? value : null;
  const u64 =
    (min: bigint) =>
    (value: string): bigint | null => {
      if (!ATOMIC.test(value)) return null;
      const parsed = BigInt(value);
      return parsed >= min && parsed <= U64_MAX ? parsed : null;
    };
  const integer =
    (min: number, max: number) =>
    (value: string): number | null => {
      if (!SMALL_INTEGER.test(value)) return null;
      const parsed = Number(value);
      return parsed >= min && parsed <= max ? parsed : null;
    };

  const cluster = required('SOLANA_CLUSTER', (value) =>
    (SOLANA_CLUSTERS as readonly string[]).includes(value)
      ? (value as SolanaCluster)
      : null,
  );
  const pin = cluster ? SOLANA_CLUSTER_PINS[cluster] : null;

  // §7.7: the program id and mint must equal the manifest for the cluster. A
  // null manifest id (mainnet in v0) can never be equalled.
  let programId = required('SOLANA_PROGRAM_ID', pubkey);
  if (programId && pin && programId !== pin.programId) {
    flag('SOLANA_PROGRAM_ID');
    programId = null;
  }
  let usdcMint = required('SOLANA_USDC_MINT', pubkey);
  if (usdcMint && pin && usdcMint !== pin.usdcMint) {
    flag('SOLANA_USDC_MINT');
    usdcMint = null;
  }
  if (!pin) {
    programId = null;
    usdcMint = null;
  }

  const claimAuthority = required('SOLANA_CLAIM_AUTHORITY_PUBKEY', pubkey);
  const feePayer = required('SOLANA_FEE_PAYER_PUBKEY', pubkey);

  // §7.7: SIWS values string-equal the §4.4 row of the environment.
  const siws = expectedSiwsPins(env.RAILWAY_ENVIRONMENT_NAME);
  const siwsDomain = required('SOLANA_SIWS_DOMAIN', (value) =>
    value === siws.domain ? value : null,
  );
  const siwsUri = required('SOLANA_SIWS_URI', (value) =>
    value === siws.uri ? value : null,
  );

  const upgradeAuthority = required('SOLANA_PROGRAM_UPGRADE_AUTHORITY', pubkey);
  const deploySlot = required('SOLANA_PROGRAM_DEPLOY_SLOT', u64(0n));
  required('SOLANA_RPC_URL', (value) => (isRpcUrlShape(value) ? true : null));
  const rpcProviderLabel = required('SOLANA_RPC_PROVIDER_LABEL', (value) =>
    PROVIDER_LABEL.test(value) ? value : null,
  );

  const cronOwner = isLegacyCronEnabled(env.CRON_ENABLED ?? '');
  const signer = cronOwner
    ? resolveSigner(env, claimAuthority, feePayer, raw, flag)
    : 'absent';

  let minPayoutAtomic = withDefault(
    'SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC',
    1000000n,
    u64(1n),
  );
  let maxPayoutAtomic = withDefault(
    'SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC',
    5000000n,
    u64(1n),
  );
  if (
    minPayoutAtomic !== null &&
    maxPayoutAtomic !== null &&
    minPayoutAtomic > maxPayoutAtomic
  ) {
    flag('SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC');
    flag('SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC');
    minPayoutAtomic = null;
    maxPayoutAtomic = null;
  }
  const maxClaimsPerDay = withDefault(
    'SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY',
    3,
    integer(1, 1000),
  );
  const maxAtomicPerDay = withDefault(
    'SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY',
    20000000n,
    u64(1n),
  );
  const feeFloorMinor = required('SOLANA_WITHDRAW_FEE_FLOOR_MINOR', u64(0n));
  const ataFeeMinor = required('SOLANA_WITHDRAW_ATA_FEE_MINOR', u64(0n));
  const fxSpreadBps = withDefault(
    'SOLANA_WITHDRAW_FX_SPREAD_BPS',
    0,
    integer(0, 10000),
  );
  const fxMaxAgeSeconds = withDefault(
    'SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS',
    93600,
    integer(1, 100_000_000),
  );
  let fxMinE8 = withDefault('SOLANA_WITHDRAW_FX_MIN_E8', 2500000000n, u64(1n));
  let fxMaxE8 = withDefault('SOLANA_WITHDRAW_FX_MAX_E8', 4500000000n, u64(1n));
  if (fxMinE8 !== null && fxMaxE8 !== null && fxMinE8 > fxMaxE8) {
    flag('SOLANA_WITHDRAW_FX_MIN_E8');
    flag('SOLANA_WITHDRAW_FX_MAX_E8');
    fxMinE8 = null;
    fxMaxE8 = null;
  }
  const priorityFeeCapMicrolamports = withDefault(
    'SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS',
    100000n,
    u64(0n),
  );
  const vaultLowAtomic = required('SOLANA_WITHDRAW_VAULT_LOW_ATOMIC', u64(0n));
  const feePayerMinLamports = required(
    'SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS',
    u64(0n),
  );

  const order = (name: SolanaRailConfigName) =>
    SOLANA_RAIL_CONFIG_NAMES.indexOf(name);
  return {
    brakes: {
      enabled: isSolanaWithdrawEnabled(env),
      requests: env.SOLANA_WITHDRAW_REQUESTS_ENABLED !== 'false',
      sender: env.SOLANA_WITHDRAW_SENDER_ENABLED !== 'false',
      reconciler: isSolanaWithdrawReconcilerEnabled(env),
    },
    cluster,
    programId,
    usdcMint,
    claimAuthority,
    feePayer,
    upgradeAuthority,
    deploySlot,
    siwsDomain,
    siwsUri,
    rpcProviderLabel,
    minPayoutAtomic,
    maxPayoutAtomic,
    maxClaimsPerDay,
    maxAtomicPerDay,
    feeFloorMinor,
    ataFeeMinor,
    fxSpreadBps,
    fxMaxAgeSeconds,
    fxMinE8,
    fxMaxE8,
    priorityFeeCapMicrolamports,
    vaultLowAtomic,
    feePayerMinLamports,
    vault: deriveVaultAddress(programId, usdcMint),
    cronOwner,
    signer,
    incomplete: [...incomplete].sort((a, b) => order(a) - order(b)),
  };
}

/** HTTPS with a host and no whitespace. Shape only; the URL is not kept. */
function isRpcUrlShape(value: string): boolean {
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * `present` only when BOTH keypairs load, each keypair's Ed25519 public key
 * (derived from its 32-byte seed) equals its own last 32 bytes AND the
 * configured pubkey. Any loaded keypair that fails is `mismatch` and is named;
 * none loaded, or only one, is `absent`.
 */
function resolveSigner(
  env: NodeJS.ProcessEnv,
  claimAuthority: string | null,
  feePayer: string | null,
  raw: (name: SolanaRailConfigName) => string | undefined,
  flag: (name: SolanaRailConfigName) => void,
): SolanaSignerState {
  const states = (
    [
      ['SOLANA_CLAIM_AUTHORITY_KEYPAIR', claimAuthority],
      ['SOLANA_FEE_PAYER_KEYPAIR', feePayer],
    ] as const
  ).map(([name, expected]) => {
    const value = raw(name);
    if (value === undefined) return 'absent';
    if (keypairMatches(value, expected)) return 'present';
    flag(name);
    return 'mismatch';
  });
  if (states.includes('mismatch')) return 'mismatch';
  return states.every((state) => state === 'present') ? 'present' : 'absent';
}

function keypairMatches(value: string, expected: string | null): boolean {
  const bytes = decodeKeypair(value);
  if (!bytes) return false;
  try {
    const derived = ed25519PublicKeyFromSeed(bytes.subarray(0, 32));
    const embedded = bytes.subarray(32);
    return (
      Buffer.from(derived).equals(embedded) &&
      expected !== null &&
      encodeBase58(derived) === expected
    );
  } catch {
    // Never let a key OpenSSL refuses fail the boot: it is a mismatch.
    return false;
  } finally {
    bytes.fill(0);
  }
}

/**
 * The 64 bytes (seed ‖ public key) of a keypair written as the solana-keygen
 * JSON array or as strict base58, else null. Never echoes the input. The
 * sender's signer loader reuses it on the cron owner; the caller zeroes the
 * returned bytes.
 */
export function decodeKeypair(value: string): Uint8Array | null {
  if (value.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 64 ||
      !parsed.every(
        (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
      )
    ) {
      return null;
    }
    return Uint8Array.from(parsed as number[]);
  }
  return decodeStrictBase58(value, 64);
}
