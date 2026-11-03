import { isRewardGrantToWalletAdjustmentEnabled } from './reward-record';

/**
 * #3504 S1 (BE-12): the switch for giving a list of rewards
 * (`POST /admin/rewards/give`), named `ADMIN_V2_REWARD_LIST_SWITCH` in the
 * contract. Off (the default, and anything but the literal `1`) answers 503
 * `REWARD_BATCH_DISABLED` and writes nothing. A list row writes only the
 * reward record, so the list is also off while
 * `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED` is not `1`. Read on every request.
 */
export const REWARD_BATCH_ENABLED_ENV = 'REWARD_BATCH_ENABLED';

export function isRewardListEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env[REWARD_BATCH_ENABLED_ENV] === '1' &&
    isRewardGrantToWalletAdjustmentEnabled(env)
  );
}
