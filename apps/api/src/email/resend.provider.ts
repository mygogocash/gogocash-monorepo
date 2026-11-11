import { Logger, Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

/**
 * DI token for the Resend client. Injecting the client (rather than `new`-ing
 * it inside EmailService) keeps EmailService unit-testable: tests provide a
 * fake `{ emails: { send } }` under this token instead of mocking the SDK.
 */
export const RESEND_CLIENT = 'RESEND_CLIENT';

/** Minimal surface EmailService depends on — the wrapper we own and mock. */
export interface ResendLike {
  emails: {
    send: (
      payload: {
        from: string;
        to: string | string[];
        subject: string;
        html?: string;
        text?: string;
        attachments?: Array<{
          filename: string;
          content: Buffer | string;
          contentType?: string;
        }>;
        /** #5724 slice 3.1: event and category, echoed back on webhook events. */
        tags?: Array<{ name: string; value: string }>;
      },
      /**
       * #5722 slice 1.3: sent as the `Idempotency-Key` header. Resend keeps a
       * key for 24 hours and answers a repeat with the first result instead
       * of sending again, so a retry after a lost answer cannot email twice.
       *
       * `signal` (#5722 review round 1) aborts the request at the attempt's
       * time limit. The SDK hands it to `fetch` and reports the abort as
       * `application_error` with a null status, like any lost answer.
       */
      options?: { idempotencyKey?: string; signal?: AbortSignal },
    ) => Promise<{
      data: { id: string } | null;
      /**
       * The SDK's error: the HTTP status (null when no answer came back) and
       * Resend's error name, such as `rate_limit_exceeded`. The message can
       * repeat the recipient, so it is never logged.
       */
      error: {
        message: string;
        statusCode?: number | null;
        name?: string;
      } | null;
      /** Response headers, lower-cased (`retry-after`); null without an answer. */
      headers?: Record<string, string> | null;
    }>;
  };
  /**
   * #5724 slice 3.1: the SDK's Standard Webhooks check for `POST
   * /webhooks/resend`. Optional on purpose: the client built without
   * RESEND_API_KEY has none, and the webhook then refuses with 503 (no key
   * means nothing was sent, so there is nothing to record).
   */
  webhooks?: {
    verify: (options: {
      payload: string;
      headers: { id: string; timestamp: string; signature: string };
      webhookSecret: string;
    }) => unknown;
  };
}

/**
 * Unavailable Resend client used when RESEND_API_KEY is not configured. A
 * missing key must not crash the whole API at bootstrap, but an attempted
 * transactional send must fail explicitly instead of returning a success-shaped
 * result. The warning intentionally excludes recipient and subject data.
 */
const createUnavailableResendClient = (logger: Logger): ResendLike => ({
  emails: {
    send: async () => {
      logger.warn(
        'Transactional email attempt rejected because RESEND_API_KEY is not configured.',
      );
      return {
        data: null,
        // Named like the SDK's own missing-key error, so the send records
        // `not_configured` and does not retry (#5722 slice 1.3).
        error: {
          message: 'Transactional email provider is not configured',
          statusCode: null,
          name: 'missing_api_key',
        },
      };
    },
  },
});

export const resendClientProvider: Provider = {
  provide: RESEND_CLIENT,
  useFactory: (config: ConfigService): ResendLike => {
    const apiKey = config.get<string>('env.RESEND_API_KEY');
    const logger = new Logger('ResendClient');
    if (!apiKey) {
      logger.warn(
        'RESEND_API_KEY not set — transactional email attempts will fail until it is configured.',
      );
      return createUnavailableResendClient(logger);
    }
    return new Resend(apiKey) as unknown as ResendLike;
  },
  inject: [ConfigService],
};
