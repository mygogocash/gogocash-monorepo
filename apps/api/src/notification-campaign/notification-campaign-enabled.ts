/**
 * The campaign SENDING brake.
 *
 * Fail-CLOSED, like `PUSH_ENABLED` next door and for a sharper reason: this is
 * the only surface in the product that can notify every member at once. The
 * repo's generic `resolveFeatureEnabled` returns `value !== '0'`, which reads an
 * unset variable as ON — a documented incident class. Here the literal string
 * `'1'` and nothing else opens the gate; unset, `'0'`, `'true'`, `' 1 '` and
 * garbage all keep campaigns dark.
 *
 * It ships UNSET, therefore disabled. Phase 6 owns turning it on, and only after
 * a dry run whose recipient count matches an independent query.
 *
 * SCOPE: composing, saving, previewing, and cancelling a campaign are always
 * allowed — they send nothing. This flag gates exactly two things: starting a
 * send, and draining the `campaign_outbox`. Flipping it off mid-flight pauses an
 * in-progress fan-out (the drain stops leasing) without losing the campaign; use
 * cancel to end it for good.
 */
export const NOTIFICATION_CAMPAIGNS_ENABLED_ENV =
  'NOTIFICATION_CAMPAIGNS_ENABLED';

/**
 * Read at SEND time and on every drain tick, never at module load, so flipping
 * the Railway variable takes effect without a deploy.
 */
export function areNotificationCampaignsEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[NOTIFICATION_CAMPAIGNS_ENABLED_ENV] === '1';
}
