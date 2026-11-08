import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EmailService } from 'src/email/email.service';
import { emailFailureKind } from 'src/email/email-delivery-error';
import type { EmailLocale } from 'src/email/theme';
import { User } from 'src/user/schemas/user.schema';

const PENDING_USER_ID_CHIP = 'see Profile after install';
const MAX_RECIPIENTS = 50;

export type ClosedBetaInviteRecipient = {
  email: string;
  locale?: EmailLocale;
  /** Optional override — when omitted we look up User by email. */
  userId?: string;
};

export type ClosedBetaInviteInput = {
  /** Google Play closed-testing opt-in / join URL (https only). */
  url: string;
  /** Play app version the cohort is onboarding onto (e.g. "0.3.1"). */
  appVersion: string;
  recipients: ClosedBetaInviteRecipient[];
  /** When true, resolve chips but do not call Resend. */
  dryRun?: boolean;
};

export type ClosedBetaInviteResultRow = {
  email: string;
  status: 'sent' | 'dry_run' | 'failed';
  userId: string;
  providerMessageId?: string;
  error?: string;
};

/**
 * Operator send path for GH #1157 / GGC-202 — closed-beta invite emails.
 * Template + EmailService already exist; this is the superadmin-gated batch
 * sender so the 22-tester cohort can be onboarded without a one-off script.
 */
@Injectable()
export class ClosedBetaInviteService {
  private readonly logger = new Logger(ClosedBetaInviteService.name);

  constructor(
    private readonly emailService: EmailService,
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {}

  async sendInvites(input: ClosedBetaInviteInput): Promise<{
    dryRun: boolean;
    sent: number;
    failed: number;
    results: ClosedBetaInviteResultRow[];
  }> {
    const url = input.url?.trim() ?? '';
    const appVersion = input.appVersion?.trim() ?? '';
    const recipients = input.recipients ?? [];
    const dryRun = input.dryRun === true;

    if (!url.startsWith('https://')) {
      throw new BadRequestException(
        'Play join URL must be an https:// Google Play closed-testing link',
      );
    }
    if (!appVersion) {
      throw new BadRequestException('appVersion is required');
    }
    if (recipients.length === 0) {
      throw new BadRequestException('At least one recipient is required');
    }
    if (recipients.length > MAX_RECIPIENTS) {
      throw new BadRequestException(
        `At most ${MAX_RECIPIENTS} recipients per request`,
      );
    }

    const results: ClosedBetaInviteResultRow[] = [];
    let sent = 0;
    let failed = 0;

    for (const recipient of recipients) {
      const email = recipient.email?.trim().toLowerCase() ?? '';
      const locale: EmailLocale = recipient.locale === 'th' ? 'th' : 'en';
      if (!email || !email.includes('@')) {
        failed += 1;
        results.push({
          email: recipient.email ?? '',
          status: 'failed',
          userId: '',
          error: 'invalid email',
        });
        continue;
      }

      const userId = await this.resolveUserId(email, recipient.userId);

      if (dryRun) {
        results.push({ email, status: 'dry_run', userId });
        continue;
      }

      try {
        const { providerMessageId } = await this.emailService.sendBetaInvite({
          to: email,
          locale,
          url,
          userId,
          appVersion,
        });
        sent += 1;
        results.push({
          email,
          status: 'sent',
          userId,
          providerMessageId,
        });
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : 'send failed';
        // The operator gets the address back in `results`; the log never
        // carries it (#5722 slice 1.3), only what kind of failure it was.
        this.logger.error(
          `Closed-beta invite send failed: ${emailFailureKind(error)}.`,
        );
        results.push({
          email,
          status: 'failed',
          userId,
          error: message,
        });
      }
    }

    return { dryRun, sent, failed, results };
  }

  private async resolveUserId(
    email: string,
    explicit?: string,
  ): Promise<string> {
    const trimmed = explicit?.trim();
    if (trimmed) {
      return trimmed;
    }

    const user = await this.userModel
      .findOne({ email: new RegExp(`^${escapeRegExp(email)}$`, 'i') })
      .lean()
      .exec();

    if (user && user._id) {
      return String(user._id);
    }
    return PENDING_USER_ID_CHIP;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
