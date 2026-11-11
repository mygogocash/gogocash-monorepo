import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_MESSAGES as MESSAGES,
  ADMIN_V2_PROBLEM_REPORT_PER_DAY,
  findProblemReportLeaks,
  isProblemReportEmail,
  isProblemReportErrorCode,
  isProblemReportRouteTemplate,
  normalizeProblemReportRequestId,
  type AdminV2ProblemReportAvailability,
  type AdminV2ProblemReportEmailSetting,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { BrandedEmailRenderer } from '../email/branded-email.renderer';
import { EmailDeliveryError } from '../email/email-delivery-error';
import { EmailService } from '../email/email.service';

import type {
  SendProblemReportDto,
  UpdateProblemReportEmailDto,
} from './dto/problem-report.dto';
import {
  PROBLEM_REPORT_SETTINGS_ID,
  ProblemReportSettings,
} from './schemas/problem-report-settings.schema';
import { ProblemReportRecord } from './schemas/problem-report-record.schema';

/**
 * The refusals the admin branches on. Each is on the client allowlist
 * (`common/feature-error-codes.ts`) and the admin shows the words as written;
 * every one that stops a send says "Nothing was sent", and the unconfirmed
 * one says it may have been.
 */
const PROBLEM_REPORT_TOO_LARGE = 'PROBLEM_REPORT_TOO_LARGE';
const PROBLEM_REPORT_NOT_REDACTED = 'PROBLEM_REPORT_NOT_REDACTED';
const PROBLEM_REPORT_NOT_CONFIGURED = 'PROBLEM_REPORT_NOT_CONFIGURED';
const PROBLEM_REPORT_DAILY_LIMIT = 'PROBLEM_REPORT_DAILY_LIMIT';
const PROBLEM_REPORT_SEND_FAILED = 'PROBLEM_REPORT_SEND_FAILED';
const PROBLEM_REPORT_SEND_UNCONFIRMED = 'PROBLEM_REPORT_SEND_UNCONFIRMED';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The email's subject carries only what the API checked by shape: the
 * correlation id (a UUID or an edge id), or a fixed phrase. Never free text.
 */
const SUBJECT = 'Problem report';
const EMAIL_TAGS = {
  event: 'admin.problem_report',
  category: 'admin_problem_report',
} as const;

type SettingsRow = {
  email?: string | null;
  updatedAt?: Date | string | null;
};

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * `o***@gogocash.co`: the first letter and the domain. The Platform activity
 * row says an address changed and roughly where it points, without handing
 * the address to everyone who can read that page.
 */
export function maskProblemReportEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

@Injectable()
export class ProblemReportService {
  private readonly logger = new Logger(ProblemReportService.name);

  constructor(
    @InjectModel(ProblemReportSettings.name)
    private readonly settingsModel: Model<ProblemReportSettings>,
    @InjectModel(ProblemReportRecord.name)
    private readonly recordModel: Model<ProblemReportRecord>,
    private readonly emailService: EmailService,
    private readonly renderer: BrandedEmailRenderer,
  ) {}

  /**
   * The stored address, only when it is still one valid address: the row is
   * written through `setEmail` alone, but nothing is sent to a value that
   * does not pass the check the setting does.
   */
  private async stored(): Promise<{
    email: string | null;
    updatedAt: string | null;
  }> {
    const row = (await this.settingsModel
      .findById(PROBLEM_REPORT_SETTINGS_ID)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .exec()) as SettingsRow | null;
    const email =
      typeof row?.email === 'string' && isProblemReportEmail(row.email.trim())
        ? row.email.trim()
        : null;
    return { email, updatedAt: isoOrNull(row?.updatedAt) };
  }

  /** Whether Send to Super Admin is offered. Never the address. */
  async availability(): Promise<AdminV2ProblemReportAvailability> {
    return { available: (await this.stored()).email !== null };
  }

  /** The address, for a Super Admin. */
  async readEmail(): Promise<AdminV2ProblemReportEmailSetting> {
    const { email, updatedAt } = await this.stored();
    return { email, updated_at: updatedAt };
  }

  /**
   * Sets the address, or clears it (null or blank). One valid address or a
   * 400; nothing is stored on a refusal. Head office only: the controller
   * has already refused anyone else.
   */
  async setEmail(
    body: UpdateProblemReportEmailDto,
    actor: AdminActor,
  ): Promise<{
    previous: string | null;
    current: AdminV2ProblemReportEmailSetting;
  }> {
    const trimmed = body.email === null ? '' : body.email.trim();
    if (trimmed !== '' && !isProblemReportEmail(trimmed)) {
      throw new BadRequestException(MESSAGES.notAnEmail);
    }
    const email = trimmed === '' ? null : trimmed;
    const { email: previous } = await this.stored();
    const saved = (await this.settingsModel
      .findByIdAndUpdate(
        PROBLEM_REPORT_SETTINGS_ID,
        {
          $set: { email, updated_by: actor.id },
          $setOnInsert: { _id: PROBLEM_REPORT_SETTINGS_ID },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec()) as SettingsRow | null;
    return {
      previous,
      current: { email, updated_at: isoOrNull(saved?.updatedAt) },
    };
  }

  /**
   * Sends one report to the stored address. In this order, each step before
   * anything costs more: the size cap, the shape of the facts, the personal
   * data check, the address, the 50-a-day ceiling, then the claim and the
   * send. Never logs or echoes the report: the refusals carry fixed words.
   */
  async send(
    actor: AdminActor,
    body: SendProblemReportDto,
  ): Promise<{ reportId: string }> {
    const report = body.report;
    if (report.length > ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS) {
      throw new PayloadTooLargeException({
        code: PROBLEM_REPORT_TOO_LARGE,
        message: MESSAGES.tooLarge,
      });
    }
    if (report.trim() === '') {
      throw new BadRequestException(MESSAGES.empty);
    }

    const route = body.route;
    const errorCode = body.error_code ?? null;
    const requestIdAsked = body.request_id ?? null;
    const requestId =
      requestIdAsked === null
        ? null
        : normalizeProblemReportRequestId(requestIdAsked);
    if (
      !isProblemReportRouteTemplate(route) ||
      (errorCode !== null && !isProblemReportErrorCode(errorCode)) ||
      (requestIdAsked !== null && requestId === null)
    ) {
      throw new BadRequestException(MESSAGES.badFacts);
    }

    if (findProblemReportLeaks(report).length > 0) {
      throw new UnprocessableEntityException({
        code: PROBLEM_REPORT_NOT_REDACTED,
        message: MESSAGES.notRedacted,
      });
    }

    const { email: address } = await this.stored();
    if (address === null) {
      throw new ServiceUnavailableException({
        code: PROBLEM_REPORT_NOT_CONFIGURED,
        message: MESSAGES.notConfigured,
      });
    }

    const since = Types.ObjectId.createFromTime(
      Math.floor((Date.now() - DAY_MS) / 1000),
    );
    const sentToday = await this.recordModel
      .countDocuments({ _id: mongoose.trusted({ $gte: since }) })
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
    if (sentToday >= ADMIN_V2_PROBLEM_REPORT_PER_DAY) {
      throw new HttpException(
        {
          code: PROBLEM_REPORT_DAILY_LIMIT,
          message: MESSAGES.dailyLimit,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // The record is the claim: it is written before the send so the ceiling
    // counts a send that is still running, and taken back below only when
    // the email certainly did not go out. Never the body, the address or a
    // screenshot: the keys are pinned in problem-report.http.spec.ts.
    const recordId = new Types.ObjectId();
    await this.recordModel.create({
      _id: recordId,
      admin_id: actor.id,
      route,
      error_code: errorCode,
      request_id: requestId,
    });

    try {
      const html = await this.renderer.renderProblemReport({
        report,
        route,
        errorCode,
        requestId,
      });
      await this.emailService.sendEmail({
        to: address,
        subject: requestId
          ? `${SUBJECT} · Ref ${requestId}`
          : `${SUBJECT} · no reference`,
        html,
        text: [
          SUBJECT,
          '',
          `Reference: ${requestId ?? 'None'}`,
          `Error code: ${errorCode ?? 'None'}`,
          `Page: ${route}`,
          '',
          report,
        ].join('\n'),
        tags: EMAIL_TAGS,
        idempotencyKey: `problem-report:${recordId.toHexString()}`,
      });
    } catch (error) {
      if (error instanceof EmailDeliveryError && error.mayHaveBeenDelivered) {
        // It may have gone out: the record stays, and the admin is told so.
        throw new ServiceUnavailableException({
          code: PROBLEM_REPORT_SEND_UNCONFIRMED,
          message: MESSAGES.sendUnconfirmed,
        });
      }
      await this.takeBackClaim(recordId);
      if (error instanceof EmailDeliveryError) {
        throw new ServiceUnavailableException({
          code: PROBLEM_REPORT_SEND_FAILED,
          message: MESSAGES.sendFailed,
        });
      }
      throw error;
    }

    return { reportId: recordId.toHexString() };
  }

  /** Deletes only the row this request wrote, by its own id. */
  private async takeBackClaim(recordId: Types.ObjectId): Promise<void> {
    try {
      await this.recordModel.deleteOne({ _id: recordId });
    } catch (error) {
      this.logger.warn(
        `problem_report claim not taken back: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }
}
