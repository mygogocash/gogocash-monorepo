import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RESEND_CLIENT, ResendLike } from './resend.provider';
import { BrandedEmailRenderer } from './branded-email.renderer';
import {
  EmailDeliveryError,
  attemptMayHaveBeenDelivered,
} from './email-delivery-error';
import type { EmailLocale } from './theme';

const DEFAULT_FROM = 'GoGoCash <noreply@gogocash.co>';

/**
 * #5722 slice 1.3: attempts per send, and the wait between them. Exponential
 * with equal jitter (half the step, plus up to half again): 250 to 500 ms
 * before the 2nd attempt, 500 to 1000 ms before the 3rd. A `retry-after` from
 * Resend lengthens a wait, never past 2 seconds. Resend's default limit is 10
 * requests a second per team.
 */
const EMAIL_SEND_ATTEMPTS = 3;
const EMAIL_RETRY_BASE_MS = 500;
const EMAIL_RETRY_MAX_MS = 2_000;

/**
 * #5722 review round 1: how long one attempt may wait for Resend, and how long
 * one send may take in all, waits included. Without them a hung connection
 * ends only at undici's 300-second header timeout, and three attempts would
 * hold the callers that wait on a send (the sign-in alert before the sign-in
 * answer, the OTP request, the withdrawal request, the quest outbox, campaign
 * batches) three times as long as one request.
 *
 * Resend usually answers well inside a second. An attempt still unanswered at
 * its limit is aborted and counts as no answer (`network`); the next attempt
 * carries the same idempotency key, so asking again cannot send twice. A
 * retry starts only when at least `EMAIL_MIN_ATTEMPT_MS` of the send's time is
 * left after its wait, and an attempt never runs past what is left. So one
 * send takes 10 seconds at most, however Resend behaves.
 *
 * A send with an attachment (the PDPA export, up to 25 MB) uploads far more,
 * so it gets 60 seconds an attempt and 2 minutes in all.
 */
const EMAIL_ATTEMPT_TIMEOUT_MS = 5_000;
const EMAIL_SEND_BUDGET_MS = 10_000;
const EMAIL_ATTACHMENT_ATTEMPT_TIMEOUT_MS = 60_000;
export const EMAIL_ATTACHMENT_SEND_BUDGET_MS = 120_000;
const EMAIL_MIN_ATTEMPT_MS = 1_000;

type ResendPayload = Parameters<ResendLike['emails']['send']>[0];
type ResendError = NonNullable<
  Awaited<ReturnType<ResendLike['emails']['send']>>['error']
>;

/** Why one attempt did not send, and whether to try again. */
type AttemptFailure = {
  kind: EmailDeliveryError['kind'];
  retryable: boolean;
  retryAfterMs?: number;
};

/** One attempt's result: the message id, or why not. */
type AttemptOutcome = { sent: string } | { failed: AttemptFailure };

/**
 * Resend error names that mean "try again later", whatever status the body
 * carries: `service_unavailable` (503 in Resend's error list),
 * `internal_server_error` (one of the SDK's error names) and
 * `concurrent_idempotent_requests` (409: a request with the same key is still
 * in progress).
 */
const RETRYABLE_RESEND_ERRORS: ReadonlySet<string> = new Set([
  'service_unavailable',
  'internal_server_error',
  'concurrent_idempotent_requests',
]);

/** Resend's quota refusals: retrying inside one send cannot help. */
const QUOTA_RESEND_ERRORS: ReadonlySet<string> = new Set([
  'daily_quota_exceeded',
  'monthly_quota_exceeded',
  'email_above_quota',
]);

/**
 * What Resend's error means for this send. Retried: a rate limit (429 or
 * `rate_limit_exceeded`), a 5xx, a name in `RETRYABLE_RESEND_ERRORS`, and no
 * answer at all (the SDK reports it as `application_error` with a null
 * status). Not retried: a used-up quota, a missing key, and every other
 * refusal, including an error with no status and no name, since only what is
 * known to be temporary is retried.
 *
 * Both the status and the name are read, because neither is promised: the SDK
 * passes Resend's error body through as `error` without adding the HTTP
 * status, and Resend's errors page lists names and statuses but not the body's
 * fields. `application_error` is also the SDK's own label for an answer it
 * could not read (an HTML page from a proxy), with that answer's status, so a
 * 4xx under that name stays a refusal. An `application_error` body with no
 * status is read as no answer (`network`); both are retried.
 */
function classifyResendError(
  error: ResendError,
): Omit<AttemptFailure, 'retryAfterMs'> {
  const status = typeof error.statusCode === 'number' ? error.statusCode : null;
  const name = typeof error.name === 'string' ? error.name : '';
  if (name === 'missing_api_key') {
    return { kind: 'not_configured', retryable: false };
  }
  if (QUOTA_RESEND_ERRORS.has(name)) {
    return { kind: 'quota_exceeded', retryable: false };
  }
  if (status === 429 || name === 'rate_limit_exceeded') {
    return { kind: 'rate_limited', retryable: true };
  }
  if (name === 'application_error') {
    if (status === null) return { kind: 'network', retryable: true };
    return status >= 500
      ? { kind: 'provider_error', retryable: true }
      : { kind: 'rejected', retryable: false };
  }
  if (RETRYABLE_RESEND_ERRORS.has(name)) {
    return { kind: 'provider_error', retryable: true };
  }
  if (status !== null && status >= 500) {
    return { kind: 'provider_error', retryable: true };
  }
  return { kind: 'rejected', retryable: false };
}

/** Resend's `retry-after`, in ms, when it is a number of seconds. */
function retryAfterMs(
  headers: Record<string, string> | null | undefined,
): number | undefined {
  const raw = headers?.['retry-after']?.trim();
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return undefined;
  return Number(raw) * 1_000;
}

/**
 * The `Idempotency-Key` Resend gets for one send: a hash of the delivery
 * ledger's `idempotency_key` (or, for a send with no ledger row, a fresh
 * random id) together with everything the request carries.
 *
 * Not the ledger key verbatim, for three reasons. Resend accepts 1 to 256
 * characters and an occurrence id is free-form. A ledger key can hold an
 * address (the contact-change occurrence does). And a day-keyed ops alert
 * (`ops-daily-report:<day>`) carries the same ledger key in every environment
 * that sends through the same Resend team: Resend refuses a reused key with a
 * different payload (409 `invalid_idempotent_request`), which would drop the
 * second environment's email. With the payload in the hash, one key always
 * means one request: the same occurrence and the same email.
 */
function resendIdempotencyKey(seed: string, payload: ResendPayload): string {
  const hash = createHash('sha256');
  hash.update(seed);
  hash.update('\0');
  hash.update(
    JSON.stringify({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      html: payload.html ?? null,
      text: payload.text ?? null,
      tags: payload.tags ?? null,
      attachments: (payload.attachments ?? []).map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType ?? null,
      })),
    }),
  );
  for (const attachment of payload.attachments ?? []) {
    hash.update('\0');
    hash.update(attachment.content);
  }
  return `gogocash-email/${hash.digest('hex')}`;
}

/** Exponential backoff with equal jitter, stretched to `retry-after`, capped. */
function retryDelayMs(attempt: number, retryAfter?: number): number {
  const step = Math.min(
    EMAIL_RETRY_MAX_MS,
    EMAIL_RETRY_BASE_MS * 2 ** (attempt - 1),
  );
  // randomInt, not Math.random: the API source sweep allows no Math.random.
  const half = Math.floor(step / 2);
  const jittered = half + randomInt(0, half + 1);
  return Math.min(EMAIL_RETRY_MAX_MS, Math.max(jittered, retryAfter ?? 0));
}

/** Localized subject line for the closed-beta invite. */
const BETA_INVITE_SUBJECT: Record<EmailLocale, string> = {
  en: "You're invited to the GoGoCash closed beta",
  th: 'คุณได้รับเชิญเข้าร่วมทดสอบ GoGoCash แบบปิด',
};

/**
 * What one send is about (#5724 slice 3.1). Every send carries it as two
 * Resend tags, so the Resend dashboard and each webhook event name the email
 * even when no ledger row holds its message id (OTP codes, campaigns, the
 * PDPA export, invites). Event keys are the catalog keys (`withdrawal.paid`,
 * `ops.fx.rate_fetch_failed`) or a fixed name for the system emails.
 */
export type EmailTags = { event: string; category: string };

/** Resend accepts only ASCII letters, digits, `_` and `-`, up to 256 each. */
const RESEND_TAG_VALUE_MAX = 256;
const RESEND_TAG_UNSAFE = /[^A-Za-z0-9_-]/g;

/**
 * A tag value Resend accepts: every other character becomes `-` (so
 * `withdrawal.paid` is `withdrawal-paid`; no catalog key holds a `-`, so the
 * key can be read back), capped at 256, and never empty. Resend refuses the
 * whole send for a bad tag, so this never lets one through.
 */
function resendTagValue(raw: string): string {
  const value = String(raw ?? '')
    .trim()
    .replace(RESEND_TAG_UNSAFE, '-')
    .slice(0, RESEND_TAG_VALUE_MAX);
  return value || 'unknown';
}

/**
 * Outbound email via Resend (https://resend.com). Replaces the previous
 * Gmail/SMTP (nodemailer) and @nestjs-modules/mailer transports — one provider,
 * one verified sending domain (gogocash.co).
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly from: string;

  constructor(
    @Inject(RESEND_CLIENT) private readonly resend: ResendLike,
    config: ConfigService,
    private readonly branded: BrandedEmailRenderer,
  ) {
    this.from = config.get<string>('env.MAIL_FROM') || DEFAULT_FROM;
  }

  /**
   * Send an email through Resend.
   * A send is successful only when Resend returns a provider message id. SDK
   * errors and missing acknowledgement are mapped to one safe, retryable 503
   * (an `EmailDeliveryError` that says what kind of failure it was); provider
   * details never enter the HTTP response or a log line.
   *
   * #5722 slice 1.3: a rate limit, a 5xx or no answer is tried again, up to 3
   * attempts with a capped, jittered wait; a refusal is not. Every attempt
   * carries one Resend idempotency key, so a retry cannot email twice. Each
   * attempt is cut off at its time limit, and the whole send ends within 10
   * seconds (2 minutes with an attachment), waits included.
   */
  async sendEmail(opts: {
    /**
     * One address, or several for an internal alert copied to a role. The
     * provider accepts both; recipients see each other, which is correct for
     * an ops team and is why this is never used for member mail.
     */
    to: string | readonly string[];
    subject: string;
    html?: string;
    text?: string;
    attachments?: Array<{
      filename: string;
      content: Buffer | string;
      contentType?: string;
    }>;
    /** Required, so no send goes out untagged. */
    tags: EmailTags;
    /**
     * #5722 slice 1.3: the delivery ledger's `idempotency_key` for this send,
     * when it has a ledger row. Resend's key is derived from it (see
     * `resendIdempotencyKey`); without one, each call gets its own.
     */
    idempotencyKey?: string;
  }): Promise<{ providerMessageId: string }> {
    const payload: ResendPayload = {
      from: this.from,
      to: typeof opts.to === 'string' ? opts.to : [...opts.to],
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      attachments: opts.attachments,
      tags: [
        { name: 'event', value: resendTagValue(opts.tags?.event) },
        { name: 'category', value: resendTagValue(opts.tags?.category) },
      ],
    };
    const idempotencyKey = resendIdempotencyKey(
      opts.idempotencyKey?.trim() || randomUUID(),
      payload,
    );
    // The tag value, never the recipient or subject: logs name the event only.
    const event = payload.tags?.[0]?.value ?? 'unknown';
    const withAttachment = (payload.attachments?.length ?? 0) > 0;
    const attemptLimitMs = withAttachment
      ? EMAIL_ATTACHMENT_ATTEMPT_TIMEOUT_MS
      : EMAIL_ATTEMPT_TIMEOUT_MS;
    const budgetMs = withAttachment
      ? EMAIL_ATTACHMENT_SEND_BUDGET_MS
      : EMAIL_SEND_BUDGET_MS;
    const startedAt = Date.now();
    const leftMs = () => budgetMs - (Date.now() - startedAt);
    // #5722 slice 1.3b: an attempt cut off at its limit, a 5xx or a 200
    // without an id may have been taken, even when a later attempt is refused.
    let mayHaveBeenDelivered = false;

    for (let attempt = 1; ; attempt += 1) {
      const outcome = await this.attemptSend(
        payload,
        idempotencyKey,
        Math.min(attemptLimitMs, leftMs()),
      );
      if ('sent' in outcome) {
        return { providerMessageId: outcome.sent };
      }
      const { kind, retryable, retryAfterMs: retryAfter } = outcome.failed;
      mayHaveBeenDelivered ||= attemptMayHaveBeenDelivered(kind);
      const delay = retryDelayMs(attempt, retryAfter);
      const canRetry = retryable && attempt < EMAIL_SEND_ATTEMPTS;
      if (!canRetry || leftMs() - delay < EMAIL_MIN_ATTEMPT_MS) {
        this.logger.error(
          `Email provider send failed for event ${event}: ${kind} after ${attempt} attempt(s)${canRetry ? ', out of time' : ''}.`,
        );
        throw new EmailDeliveryError(kind, mayHaveBeenDelivered);
      }
      this.logger.warn(
        `Email provider answered ${kind} for event ${event}, attempt ${attempt} of ${EMAIL_SEND_ATTEMPTS}; retrying in ${delay} ms.`,
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /**
   * One request to Resend, read into an outcome. Never throws, and never
   * waits past `timeoutMs`: the request is aborted then and counts as no
   * answer. The race, not the signal alone, holds the limit, so a client that
   * ignores the signal cannot hold the send either.
   */
  private async attemptSend(
    payload: ResendPayload,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<AttemptOutcome> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });
    let result: Awaited<ReturnType<ResendLike['emails']['send']>> | null;
    try {
      result = await Promise.race([
        this.resend.emails.send(payload, {
          idempotencyKey,
          signal: controller.signal,
        }),
        timedOut,
      ]);
    } catch {
      // The real SDK reports a failed request as an error result; a throw is
      // treated as no answer. The thrown object is not logged: provider errors
      // may echo recipient data.
      return { failed: { kind: 'network', retryable: true } };
    } finally {
      clearTimeout(timer);
    }

    if (result === null) {
      // No answer in time. Resend may still have taken the request; the next
      // attempt's same idempotency key makes asking again safe.
      return { failed: { kind: 'network', retryable: true } };
    }

    if (result.error) {
      return {
        failed: {
          ...classifyResendError(result.error),
          retryAfterMs: retryAfterMs(result.headers),
        },
      };
    }

    const providerMessageId = result.data?.id?.trim();
    if (!providerMessageId) {
      // Resend took the request; asking again with the same key would only
      // replay this same answer.
      return { failed: { kind: 'no_message_id', retryable: false } };
    }
    return { sent: providerMessageId };
  }

  /**
   * Send a verification OTP (English template). Used by the LINE-signup
   * email-OTP flow (POST /auth/email/request-otp), the member MyCashback claim
   * and the approver's contact-change code.
   *
   * `validForMinutes` is the caller's own code lifetime (#5722): the sign-up
   * code lives 5 minutes and the other two live 10, and one fixed "5 minutes"
   * told those members their code had died while it still worked.
   */
  async sendOtp(
    email: string,
    otp: string,
    validForMinutes: number,
  ): Promise<void> {
    const html = await this.branded.renderOtp(otp, validForMinutes);
    await this.sendEmail({
      to: email,
      subject: 'Your GOGOCASH Verification Code',
      html,
      text: `Your GOGOCASH verification code is ${otp}. It expires in ${validForMinutes} minutes.`,
      tags: { event: 'auth.email_code', category: 'otp' },
    });
  }

  /**
   * Admin MyCashback link OTP. Separate from sendOtp: that template tells the
   * customer never to share the code with staff, which is the opposite of this
   * flow.
   *
   * `validForMinutes` is the sender's own code lifetime, from the constant that
   * sets the stored expiry, like `sendOtp` (#5722 review round 1).
   */
  async sendMyCashbackLinkOtp(opts: {
    to: string;
    otp: string;
    userHint: string;
    validForMinutes: number;
  }): Promise<void> {
    const html = await this.branded.renderMyCashbackLinkOtp(
      opts.otp,
      opts.userHint,
      opts.validForMinutes,
    );
    await this.sendEmail({
      to: opts.to,
      subject: 'Your GoGoCash MyCashback link code',
      html,
      text: `A GoGoCash operator asked to attach your MyCashback balance to account ${opts.userHint}. Your code is ${opts.otp}. It expires in ${opts.validForMinutes} minutes. Give it to that operator. If nobody contacted you, ignore this email.`,
      tags: { event: 'mycashback.link_code', category: 'otp' },
    });
  }

  /**
   * Send a closed-beta invite (EN/TH) onboarding a tester into the invite-only
   * Google Play closed test. The body carries the User ID and Play app version
   * so bug reports stay traceable; the plain-text fallback repeats them and the
   * join link for clients that strip HTML.
   */
  async sendBetaInvite(opts: {
    to: string;
    locale: EmailLocale;
    url: string;
    userId: string;
    appVersion: string;
  }): Promise<{ providerMessageId: string }> {
    const html = await this.branded.renderBetaInvite({
      locale: opts.locale,
      url: opts.url,
      userId: opts.userId,
      appVersion: opts.appVersion,
    });
    return this.sendEmail({
      to: opts.to,
      subject: BETA_INVITE_SUBJECT[opts.locale],
      html,
      text: `Join the GoGoCash closed beta on Google Play: ${opts.url}\n\nUser ID: ${opts.userId}\nPlay app version: ${opts.appVersion}`,
      tags: { event: 'beta.invite', category: 'invite' },
    });
  }
}
