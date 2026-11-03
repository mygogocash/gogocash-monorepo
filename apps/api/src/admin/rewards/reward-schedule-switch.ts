import { isRewardGrantToWalletAdjustmentEnabled } from './reward-record';

/**
 * #3504 S2 (BE-12): the switch for paying a reward later, named
 * `ADMIN_V2_REWARD_SCHEDULE_SWITCH` in the contract. Off (the default, and
 * anything but the literal `1`): a list whose new row pays later answers 503
 * `REWARD_SCHEDULE_DISABLED` and nothing in it is written, and the worker
 * pays nothing, so a payout already kept stays `scheduled` and pays late once
 * the switch is back on. A later payout pays through the reward record, so it
 * is also off while `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED` is not `1`. Read
 * on every request and every tick; set on `gogocash-api` and
 * `gogocash-worker`.
 */
export const REWARD_SCHEDULE_ENABLED_ENV = 'REWARD_SCHEDULE_ENABLED';

export function isRewardScheduleEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env[REWARD_SCHEDULE_ENABLED_ENV] === '1' &&
    isRewardGrantToWalletAdjustmentEnabled(env)
  );
}
