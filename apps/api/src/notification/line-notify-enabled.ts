/**
 * The switch for member notifications over LINE.
 *
 * Fail-CLOSED like `PUSH_ENABLED`: only the literal string `'1'` opens it, and
 * it ships unset. Read on every call, never at module load, so a Railway change
 * applies without a deploy.
 *
 * Scope is TRANSACTIONAL events only (the notification catalog). Promotional,
 * campaign, broadcast and multicast LINE messages stay forbidden by policy
 * (knowledge/compliance/phase-1-channels.md) whatever this flag says; nothing on
 * the campaign path can reach the LINE transport.
 *
 * The flag alone is not enough to send. The Messaging API token
 * (`LINE_MESSAGING_CHANNEL_TOKEN`, shared with the support inbox) must be set,
 * and a member must have a linked LINE account (`User.id_line`) and
 * `line_enabled: true`.
 */
const LINE_NOTIFY_ENABLED_ENV = 'LINE_NOTIFY_ENABLED';

/** The LINE Official Account Messaging API token the support inbox already uses. */
const LINE_MESSAGING_CHANNEL_TOKEN_ENV = 'LINE_MESSAGING_CHANNEL_TOKEN';

export function isLineNotifyEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[LINE_NOTIFY_ENABLED_ENV] === '1';
}

export function lineMessagingChannelToken(
  env: NodeJS.Dict<string> = process.env,
): string {
  return String(env[LINE_MESSAGING_CHANNEL_TOKEN_ENV] ?? '').trim();
}

/**
 * True when a LINE notification could actually be sent: switched on AND a
 * token to send with. A switched-on channel with no token would accept opt-ins
 * it can never honour.
 */
export function isLineNotifyAvailable(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return isLineNotifyEnabled(env) && lineMessagingChannelToken(env).length > 0;
}
