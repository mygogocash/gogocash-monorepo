/**
 * The switch and secret for `POST /webhooks/resend` (#5724 slice 3.1).
 *
 * Fail-CLOSED like `LINE_NOTIFY_ENABLED`: only the literal string `'1'` opens
 * the route; unset, `0`, `true` and `' 1 '` keep it answering 503 before the
 * signature, the body or the database is read. It ships unset. Read on every
 * request, never at module load.
 *
 * The switch alone is not enough: `RESEND_WEBHOOK_SECRET` (the `whsec_...`
 * signing secret Resend shows when the webhook is created) and
 * `RESEND_API_KEY` must both be set. Creating the webhook in Resend and
 * setting the secret are the founder's production steps (epic #5721,
 * decision 7).
 */
const RESEND_WEBHOOK_ENABLED_ENV = 'RESEND_WEBHOOK_ENABLED';

const RESEND_WEBHOOK_SECRET_ENV = 'RESEND_WEBHOOK_SECRET';

export function isResendWebhookEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[RESEND_WEBHOOK_ENABLED_ENV] === '1';
}

/** The signing secret, trimmed; empty when unset. Never logged. */
export function resendWebhookSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  return String(env[RESEND_WEBHOOK_SECRET_ENV] ?? '').trim();
}
