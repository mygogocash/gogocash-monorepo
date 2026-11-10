import { createElement } from 'react';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { renderEmailHtml } from './templates/render';
import {
  PdpaExportEmail,
  type PdpaExportVariant,
} from './templates/pdpa-export-email';
import { BetaInviteEmail } from './templates/beta-invite-email';
import {
  AdminInviteEmail,
  AdminPasswordResetEmail,
} from './templates/admin-emails';
import {
  NotificationEmail,
  type NotificationCategoryTag,
  type NotificationEmailLocale,
} from './templates/notification-email';
import { OpsAlertEmail } from './templates/ops-alert-email';
import { ProblemReportEmail } from './templates/problem-report-email';
import {
  OtpEmail,
  LoginOtpEmail,
  MyCashbackLinkOtpEmail,
} from './templates/otp-emails';
import type { EmailLocale } from './theme';

/**
 * Renders branded transactional emails to email-safe HTML. Injectable so the
 * env-configured logo URL is supplied once here, keeping template components
 * pure and env-free. One method per email type; all return `Promise<string>`.
 * Uses `createElement` (not JSX) so this stays a plain `.ts` provider.
 */
@Injectable()
export class BrandedEmailRenderer {
  constructor(private readonly config: ConfigService) {}

  private get logoUrl(): string {
    return this.config.get<string>('env.EMAIL_LOGO_URL') ?? '';
  }

  /** PDPA data-export email (attachment or signed-link variant, EN/TH). */
  renderPdpaExport(opts: {
    locale: EmailLocale;
    variant: PdpaExportVariant;
    url?: string;
  }): Promise<string> {
    return renderEmailHtml(
      createElement(PdpaExportEmail, { logoUrl: this.logoUrl, ...opts }),
    );
  }

  /** Closed-beta invite email (invite-only Google Play closed test, EN/TH). */
  renderBetaInvite(opts: {
    locale: EmailLocale;
    url: string;
    userId: string;
    appVersion: string;
  }): Promise<string> {
    return renderEmailHtml(
      createElement(BetaInviteEmail, { logoUrl: this.logoUrl, ...opts }),
    );
  }

  /** Admin invitation email (graphite admin variant). */
  renderAdminInvite(role: string, url: string): Promise<string> {
    return renderEmailHtml(
      createElement(AdminInviteEmail, { logoUrl: this.logoUrl, role, url }),
    );
  }

  /** Admin password-reset email (graphite admin variant). */
  renderAdminReset(url: string): Promise<string> {
    return renderEmailHtml(
      createElement(AdminPasswordResetEmail, { logoUrl: this.logoUrl, url }),
    );
  }

  /**
   * Transactional user notification (money / rewards / security).
   *
   * `locale` is the language the copy catalog actually rendered the body in, so
   * the template chrome matches it. Omitted = English, for callers that predate
   * the locale catalog.
   */
  renderNotification(opts: {
    subject: string;
    lines: readonly string[];
    category: NotificationCategoryTag;
    locale?: NotificationEmailLocale;
  }): Promise<string> {
    return renderEmailHtml(
      createElement(NotificationEmail, { logoUrl: this.logoUrl, ...opts }),
    );
  }

  /**
   * Internal operations alert (graphite admin variant, no member opt-out line).
   * Kept distinct from `renderNotification` because that template hardcodes a
   * "turn these off in Account settings" line that makes no sense in an email to
   * an ops mailbox.
   */
  renderOpsAlert(opts: {
    subject: string;
    lines: readonly string[];
    tag: string;
    rows?: readonly { label: string; value: string; group?: number }[];
    items?: readonly string[];
    tableHeader?: readonly string[];
    table?: readonly (readonly string[])[];
    footerRows?: readonly { label: string; value: string; group?: number }[];
    closingLines?: readonly string[];
    cta?: { label: string; href: string };
  }): Promise<string> {
    return renderEmailHtml(
      createElement(OpsAlertEmail, { logoUrl: this.logoUrl, ...opts }),
    );
  }

  /**
   * The "Problem report" an admin sends to the Super Admin address (#5710 E7,
   * graphite admin variant). The report is text, escaped on render.
   */
  renderProblemReport(opts: {
    report: string;
    route: string;
    errorCode: string | null;
    requestId: string | null;
    /** A masked screenshot is attached to the email (E4): said in words, never drawn. */
    hasScreenshot: boolean;
  }): Promise<string> {
    return renderEmailHtml(
      createElement(ProblemReportEmail, { logoUrl: this.logoUrl, ...opts }),
    );
  }

  /** Email-verification OTP (English), stating the caller's code lifetime. */
  renderOtp(otp: string, validForMinutes: number): Promise<string> {
    return renderEmailHtml(
      createElement(OtpEmail, { logoUrl: this.logoUrl, otp, validForMinutes }),
    );
  }

  /** Login OTP (Thai). */
  renderLoginOtp(otp: string): Promise<string> {
    return renderEmailHtml(
      createElement(LoginOtpEmail, { logoUrl: this.logoUrl, otp }),
    );
  }

  /** Admin MyCashback balance-link OTP (English), stating the code lifetime. */
  renderMyCashbackLinkOtp(
    otp: string,
    userHint: string,
    validForMinutes: number,
  ): Promise<string> {
    return renderEmailHtml(
      createElement(MyCashbackLinkOtpEmail, {
        logoUrl: this.logoUrl,
        otp,
        userHint,
        validForMinutes,
      }),
    );
  }
}
