/**
 * #5305: the opt-in switch for refusing an admin's Remove flag on a flag the
 * system set (knowledge/delivery/kill-switches.md).
 *
 * Clearing a flag releases the hold: under `HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED`
 * an admin unflag puts the order into the withdrawable balance, and a cleared
 * flag also lets the order count for the quest provisional score. Held
 * conversions releases a system hold only after its check; with this switch
 * on, `PUT /admin/transactions/:id/flag` cannot skip that check.
 *
 * Fail-closed: only the literal `1` turns it on; unset, `0`, `true` or any
 * other value keeps today's route, which removes any flag. Read on every
 * request, never at module load.
 */
const SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED_ENV =
  'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';

export function systemFlagRemovalRefuseEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED_ENV] === '1';
}
