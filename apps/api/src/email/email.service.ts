import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RESEND_CLIENT, ResendLike } from './resend.provider';
import { BrandedEmailRenderer } from './branded-email.renderer';
import type { EmailLocale } from './theme';

const DEFAULT_FROM = 'GoGoCash <noreply@gogocash.co>';
const DELIVERY_UNAVAILABLE_MESSAGE =
  'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.';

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
   * errors and missing acknowledgement are mapped to one safe, retryable 503;
   * provider details never enter the HTTP response.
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
  }): Promise<{ providerMessageId: string }> {
    let result: Awaited<ReturnType<ResendLike['emails']['send']>>;
    try {
      result = await this.resend.emails.send({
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
      });
    } catch {
      // Do not log the thrown SDK object: provider errors may echo recipient
      // data. The public exception is intentionally stable and actionable.
      this.logger.error(
        'Email provider request failed before acknowledgement.',
      );
      throw new ServiceUnavailableException(DELIVERY_UNAVAILABLE_MESSAGE);
    }

    if (result.error) {
      this.logger.error('Email provider rejected an outbound message.');
      throw new ServiceUnavailableException(DELIVERY_UNAVAILABLE_MESSAGE);
    }

    const providerMessageId = result.data?.id?.trim();
    if (!providerMessageId) {
      this.logger.error(
        'Email provider returned without an acknowledgement message id.',
      );
      throw new ServiceUnavailableException(DELIVERY_UNAVAILABLE_MESSAGE);
    }

    return { providerMessageId };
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
