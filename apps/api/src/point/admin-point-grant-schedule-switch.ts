/**
 * #4970 S2 (BE-13): the switch for giving points later or after approval,
 * named `ADMIN_V2_POINT_GRANT_SCHEDULE_SWITCH` in the contract. Fail-closed:
 * on only for the literal `1`. Unset, `0`, `true` and any other spelling
 * keep it off: the create and approve routes answer 503
 * `POINT_GRANT_SCHEDULE_DISABLED` and store nothing, and the worker job gives
 * nothing. "Give now" does not read it. Read on every request and every tick
 * from the env it is handed, so a test can pass one in; set on
 * `gogocash-api` and `gogocash-worker` only when the founder turns it on.
 */
export const ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV =
  'ADMIN_POINT_GRANT_SCHEDULE_ENABLED';

export function isAdminPointGrantScheduleEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV] === '1';
}
