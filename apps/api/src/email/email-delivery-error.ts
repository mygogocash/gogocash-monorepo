import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Why an email was not sent (#5722 slice 1.3), recorded as
 * `provider_error_kind` on a `failed` row of both email ledgers
 * (`notificationdeliveries`, `opsalertdeliveries`). A plain word, never the
 * provider's message, which can repeat the recipient's address.
 *
 * - `rate_limited`: Resend answered 429 `rate_limit_exceeded` on every attempt.
 * - `quota_exceeded`: Resend's daily or monthly quota is used up (429, not
 *   retried: the daily quota resets at midnight UTC, the monthly one never
 *   within a send).
 * - `provider_error`: Resend answered 5xx, or a request with the same
 *   idempotency key was still in progress (409), on every attempt.
 * - `network`: no answer from Resend on any attempt.
 * - `rejected`: Resend refused the email (400, 403, 409 for a key reused with
 *   another payload, 422, or an error it did not label). Never retried.
 * - `not_configured`: no `RESEND_API_KEY`, or Resend says the key is missing.
 * - `no_message_id`: Resend answered without the id of the email it took.
 * - `internal`: something on our side failed around the send (the render, the
 *   recipient lookup), not the provider.
 */
export type EmailProviderErrorKind =
  | 'rate_limited'
  | 'quota_exceeded'
  | 'provider_error'
  | 'network'
  | 'rejected'
  | 'not_configured'
  | 'no_message_id'
  | 'internal';

/** The one message every failed send answers with; provider detail stays out. */
const DELIVERY_UNAVAILABLE_MESSAGE =
  'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.';

/**
 * A failed send. Still the same 503 every caller and HTTP response already
 * knew (it is a `ServiceUnavailableException` with the same message); the kind
 * rides along as a property for the ledgers and never reaches a response body.
 */
export class EmailDeliveryError extends ServiceUnavailableException {
  constructor(readonly kind: Exclude<EmailProviderErrorKind, 'internal'>) {
    super(DELIVERY_UNAVAILABLE_MESSAGE);
  }
}

/** The kind to record for whatever a send threw. */
export function emailFailureKind(error: unknown): EmailProviderErrorKind {
  return error instanceof EmailDeliveryError ? error.kind : 'internal';
}
