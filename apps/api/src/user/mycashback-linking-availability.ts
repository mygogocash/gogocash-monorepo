/**
 * Product kill switch for creating new MyCashback account links.
 *
 * Existing persisted links and their balance/withdrawal history are outside
 * this gate. Environment configuration remains fail-closed and cannot override
 * this source-owned disable switch.
 */
const MYCASHBACK_ACCOUNT_LINKING_ENABLED = false;

const MYCASHBACK_LINKING_DISABLED_MESSAGE =
  'MyCashback account linking is product-disabled; apply mode is unavailable.';

export function resolveMyCashbackClaimEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    MYCASHBACK_ACCOUNT_LINKING_ENABLED &&
    env.MYCASHBACK_CLAIM_ENABLED?.trim().toLowerCase() === 'true'
  );
}

/**
 * Maintenance runners may retain read-only audit mode, but must fail before
 * opening a database connection when an operator requests a linking write.
 */
export function assertMyCashbackAccountLinkingEnabled(): void {
  if (!MYCASHBACK_ACCOUNT_LINKING_ENABLED) {
    throw new Error(MYCASHBACK_LINKING_DISABLED_MESSAGE);
  }
}
