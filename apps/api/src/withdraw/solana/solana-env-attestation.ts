import { resolveDeployEnvironment } from '../../common/platform-identity';
import { SOLANA_SIWS_PINS, type SolanaCluster } from './solana-cluster-pins';

/**
 * Positive environment attestation of contract v0 §7.7, as a pure function.
 *
 * A devnet payout against the production ledger would mark real cashback as
 * paid in worthless tokens, so the rail is usable only on an explicit match of
 * Railway environment, cluster and the extra condition of that row. Anything
 * else is `env_guard=blocked`. Exact string comparisons throughout: a
 * `Production` or ` preview` is "any other value", never a near miss.
 */

export type SolanaAttestedEnvironment = 'preview' | 'production' | 'local';

/** The first condition that failed. Closed vocabulary, logged, never returned. */
export type SolanaEnvGuardBlock =
  | 'environment_not_allowed'
  | 'cluster_not_allowed'
  | 'local_devnet_not_opted_in'
  | 'mongo_not_loopback'
  | 'pilot_not_approved'
  | 'deployment_identity_missing'
  | 'deployment_identity_mismatch';

/** `solana_rail_state._id = 'deployment_identity'` fields that must match. */
export interface SolanaDeploymentIdentity {
  readonly cluster: string;
  readonly genesis_hash: string;
  readonly program_id: string;
  readonly vault: string;
}

export interface SolanaEnvAttestationInput {
  /**
   * `solanaAttestedEnvironmentName(env)`: DEPLOY_ENV, else
   * `RAILWAY_ENVIRONMENT_NAME`; undefined or blank means local.
   */
  readonly railwayEnvironmentName: string | undefined;
  /** Validated `SOLANA_CLUSTER`, null when missing or malformed. */
  readonly cluster: SolanaCluster | null;
  /** `SOLANA_WITHDRAW_LOCAL_DEVNET`. */
  readonly localDevnet: string | undefined;
  /** `MONGO_URI`, inspected for its hosts only. */
  readonly mongoUri: string | undefined;
  /** `SOLANA_WITHDRAW_PILOT_APPROVED`. */
  readonly pilotApproved: string | undefined;
  /** The stored marker; null when absent or unreadable. Production only. */
  readonly deploymentIdentity: SolanaDeploymentIdentity | null;
  /** The running config's identity; null when it cannot be formed. */
  readonly runningIdentity: SolanaDeploymentIdentity | null;
}

/** `reason` is null exactly when `ok` is true. */
export interface SolanaEnvAttestation {
  readonly ok: boolean;
  readonly environment: SolanaAttestedEnvironment | 'other';
  readonly reason: SolanaEnvGuardBlock | null;
}

/**
 * Stands in for the environment name when DEPLOY_ENV and Railway's name
 * disagree: not `preview`, `production` or blank, so `classify` reads it as
 * `other` (every row blocks), and not `production`, so the SIWS row and the
 * production marker read never select production.
 */
const CONFLICTING_ENVIRONMENT_NAME = 'conflicting-deploy-env';

/**
 * The environment name the rail attests and pins SIWS by (§7.7): DEPLOY_ENV,
 * else Railway's RAILWAY_ENVIRONMENT_NAME, raw (common/platform-identity.ts),
 * so the exact comparisons here see what they always saw on Railway.
 */
export function solanaAttestedEnvironmentName(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const deployment = resolveDeployEnvironment(env);
  return deployment.source === 'conflict'
    ? CONFLICTING_ENVIRONMENT_NAME
    : deployment.value;
}

function classify(
  name: string | undefined,
): SolanaAttestedEnvironment | 'other' {
  if (name === undefined || name === '') return 'local';
  if (name === 'preview' || name === 'production') return name;
  return 'other';
}

function sameIdentity(
  stored: SolanaDeploymentIdentity,
  running: SolanaDeploymentIdentity,
): boolean {
  return (
    stored.cluster === running.cluster &&
    stored.genesis_hash === running.genesis_hash &&
    stored.program_id === running.program_id &&
    stored.vault === running.vault
  );
}

export function attestSolanaEnvironment(
  input: SolanaEnvAttestationInput,
): SolanaEnvAttestation {
  const environment = classify(input.railwayEnvironmentName);
  const blocked = (reason: SolanaEnvGuardBlock): SolanaEnvAttestation => ({
    ok: false,
    environment,
    reason,
  });
  const attested: SolanaEnvAttestation = {
    ok: true,
    environment,
    reason: null,
  };

  switch (environment) {
    case 'preview':
      return input.cluster === 'devnet'
        ? attested
        : blocked('cluster_not_allowed');
    case 'production':
      if (input.cluster !== 'mainnet') return blocked('cluster_not_allowed');
      if (input.pilotApproved !== 'true') return blocked('pilot_not_approved');
      if (!input.deploymentIdentity) {
        return blocked('deployment_identity_missing');
      }
      if (
        !input.runningIdentity ||
        !sameIdentity(input.deploymentIdentity, input.runningIdentity)
      ) {
        return blocked('deployment_identity_mismatch');
      }
      return attested;
    case 'local':
      if (input.cluster !== 'devnet') return blocked('cluster_not_allowed');
      if (input.localDevnet !== 'true') {
        return blocked('local_devnet_not_opted_in');
      }
      if (!isLoopbackMongoUri(input.mongoUri)) {
        return blocked('mongo_not_loopback');
      }
      return attested;
    default:
      return blocked('environment_not_allowed');
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * True only when every host of a `mongodb://` URI is loopback. An SRV URI is
 * never loopback (it resolves through DNS). The URI is parsed for its hosts
 * and nothing is kept or logged: it may carry credentials.
 */
export function isLoopbackMongoUri(uri: string | undefined): boolean {
  const match = /^mongodb:\/\/([^/?#]+)/.exec(uri ?? '');
  if (!match) return false;
  const authority = match[1].slice(match[1].lastIndexOf('@') + 1);
  return authority.split(',').every((entry) => {
    const host = entry.startsWith('[')
      ? entry.slice(1, entry.indexOf(']'))
      : entry.split(':')[0];
    return LOOPBACK_HOSTS.has(host.toLowerCase());
  });
}

/**
 * The §4.4 SIWS row `SOLANA_SIWS_DOMAIN` and `SOLANA_SIWS_URI` must equal:
 * production uses the production row, preview, local and any other
 * environment the staging row.
 */
export function expectedSiwsPins(railwayEnvironmentName: string | undefined): {
  readonly domain: string;
  readonly uri: string;
} {
  return railwayEnvironmentName === 'production'
    ? SOLANA_SIWS_PINS.production
    : SOLANA_SIWS_PINS.staging;
}
