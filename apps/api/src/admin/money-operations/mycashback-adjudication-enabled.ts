/**
 * Switch for recording MyCashback ownership decisions. It is off unless the
 * variable is exactly `true`. Read on every call, never at module load.
 */
export function isMyCashbackAdjudicationEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.MYCASHBACK_ADJUDICATION_ENABLED === 'true';
}
