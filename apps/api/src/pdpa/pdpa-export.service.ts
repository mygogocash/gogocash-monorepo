import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import mongoose, { Model, Types } from 'mongoose';
import { PassThrough } from 'stream';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { EmailService } from 'src/email/email.service';
import { emailMayHaveBeenDelivered } from 'src/email/email-delivery-error';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import { DataExportClaim } from './schemas/data-export-claim.schema';
import {
  DataExportRequest,
  type DataExportDelivery,
} from './schemas/data-export-request.schema';
import { PdpaGatherService, type PdpaDataBundle } from './pdpa-gather.service';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const RATE_LIMIT_MS = 24 * 60 * 60 * 1000;
/**
 * P-M1 (#5862): how long a claimed export slot holds before another request
 * may take it over. Well past the longest export: the attachment email alone
 * may take 2 minutes (email.service.ts), and the gather and an R2 upload come
 * before it. Only a request that never finished (a crash or a redeploy
 * mid-export) leaves a slot this old.
 */
const EXPORT_CLAIM_STALE_MS = 15 * 60 * 1000;
/** #5724 slice 3.1: the Resend tags on both export emails. */
const PDPA_EXPORT_EMAIL_TAGS = {
  event: 'pdpa.data_export',
  category: 'privacy',
} as const;
/**
 * Exported for the retention sweep (#2227): an export object is deletable once
 * this window (plus the sweep's grace) has passed, because the only pointer to
 * it — the signed link in the member's email — is dead.
 */
export const SIGNED_URL_TTL_SECONDS = 24 * 60 * 60;
/**
 * Key contract shared with `pdpa-export-retention.service.ts`. Uploads write
 * `${PDPA_EXPORT_OBJECT_PREFIX}<userId>/<epochMs>-gogocash-data-export.zip`;
 * the retention sweep parses the epoch back out of the key, so a change here
 * must update `parsePdpaExportObjectKey` and its spec in the same commit.
 */
export const PDPA_EXPORT_OBJECT_PREFIX = 'pdpa-exports/';

/**
 * #5722 (founder decision, 7 Nov 2026): the answer when the export email may
 * have been delivered, on the failed request (503) and on a request within the
 * next 24 hours (429), which that failure counts toward. The member is sent to
 * the inbox instead of a retry that is refused for a day. The app words its
 * toast from the code, in English, Thai or Vietnamese
 * (apps/app/src/pdpa/api.ts `pdpaExportErrorMessage`), so it must stay in
 * FEATURE_ERROR_CODES. An export that was certainly not sent keeps the email
 * service's own 503, and a sent export its own 429 words, with no code.
 */
const PDPA_EXPORT_EMAIL_UNCONFIRMED = 'PDPA_EXPORT_EMAIL_UNCONFIRMED';
const PDPA_EXPORT_EMAIL_UNCONFIRMED_MESSAGE =
  'We could not confirm your export email was sent. Check your inbox and spam folder; you can ask again in 24 hours.';

function exportEmailUnconfirmed(
  status: HttpStatus.SERVICE_UNAVAILABLE | HttpStatus.TOO_MANY_REQUESTS,
  cause?: unknown,
): HttpException {
  return new HttpException(
    {
      code: PDPA_EXPORT_EMAIL_UNCONFIRMED,
      message: PDPA_EXPORT_EMAIL_UNCONFIRMED_MESSAGE,
    },
    status,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * The 429 for a second export within 24 hours. No code: the app shows its
 * generic submit line for a 429 without one (apps/app/src/pdpa/api.ts
 * `pdpaExportErrorMessage`); other API callers read these words.
 */
function alreadyRequestedRefusal(): HttpException {
  return new HttpException(
    'You already requested a data export in the last 24 hours. Please try again tomorrow.',
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/**
 * R1-L2 (#5862 review round 1): the 429 for a request that finds the member's
 * export slot held, by an export still running or by one a crash left (taken
 * over after `EXPORT_CLAIM_STALE_MS`). Not the 24-hour words: the running
 * export may still fail on our side, and then the member may ask again at
 * once. Same status and no code, like the 24-hour refusal, so the app answers
 * it the same way.
 */
function exportInProgressRefusal(): HttpException {
  return new HttpException(
    'A data export is already being prepared. Check your email, or try again in a few minutes.',
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

export type PdpaDataExportResult = {
  requestId: string;
  status: 'sent' | 'failed';
  delivery: DataExportDelivery;
};

@Injectable()
export class PdpaExportService {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(PdpaExportService.name);
  constructor(
    @InjectModel(DataExportRequest.name)
    private readonly requestModel: Model<DataExportRequest>,
    @InjectModel(DataExportClaim.name)
    private readonly claimModel: Model<DataExportClaim>,
    private readonly gatherService: PdpaGatherService,
    private readonly emailService: EmailService,
    private readonly r2: R2ObjectStorageService,
    private readonly branded: BrandedEmailRenderer,
    @Optional() private readonly analytics?: AnalyticsService,
  ) {}

  /**
   * P-M1 (#5862): the member's export slot is claimed before anything else
   * and given back when the request ends, whatever the outcome. The 24-hour
   * check reads the request rows, which are written only after the email, so
   * without the slot requests sent together all passed it, and each built a
   * zip of up to 25 MB in memory and sent an email. A request that finds the
   * slot taken gets a 429 that says an export is being prepared (R1-L2).
   *
   * Giving the slot back on every outcome is deliberate: the day is counted
   * by the request rows (a sent export, or a failed one that may have been
   * delivered), never by the slot, so a gather, zip or send that fails on our
   * side leaves the member free to ask again at once.
   */
  async requestDataExport(
    userId: string,
    locale: 'en' | 'th' = 'en',
  ): Promise<PdpaDataExportResult> {
    const memberId = new Types.ObjectId(userId);
    const claimToken = await this.claimExportSlot(memberId);
    if (claimToken === null) {
      throw exportInProgressRefusal();
    }
    try {
      return await this.exportForMember(userId, locale);
    } finally {
      await this.releaseExportSlot(memberId, claimToken);
    }
  }

  /**
   * Claims the member's slot: inserts it, or takes over one older than
   * `EXPORT_CLAIM_STALE_MS`. A slot that is held fails the upsert's insert
   * on the unique `_id` (E11000), which answers null. The range in the filter
   * keeps MongoDB from retrying that insert as an update.
   */
  private async claimExportSlot(
    memberId: Types.ObjectId,
  ): Promise<string | null> {
    const now = new Date();
    const token = randomUUID();
    try {
      await this.claimModel.updateOne(
        {
          _id: memberId,
          claimedAt: mongoose.trusted({
            $lt: new Date(now.getTime() - EXPORT_CLAIM_STALE_MS),
          }),
        },
        { $set: { claimedAt: now, token } },
        { upsert: true },
      );
      return token;
    } catch (error) {
      if (isDuplicateKeyError(error)) return null;
      throw error;
    }
  }

  /**
   * Best effort: the export has already been answered, so a failed delete is
   * logged (error name only) and the slot frees itself after
   * `EXPORT_CLAIM_STALE_MS`.
   */
  private async releaseExportSlot(
    memberId: Types.ObjectId,
    token: string,
  ): Promise<void> {
    try {
      await this.claimModel.deleteOne({ _id: memberId, token });
    } catch (error) {
      this.logger.warn(
        `Data export slot was not given back; it frees itself in ${
          EXPORT_CLAIM_STALE_MS / 60_000
        } minutes: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }

  private async exportForMember(
    userId: string,
    locale: 'en' | 'th',
  ): Promise<PdpaDataExportResult> {
    await this.assertRateLimit(userId);

    const bundle = await this.gatherService.gatherForUser(userId);
    const email =
      typeof bundle.profile.email === 'string'
        ? bundle.profile.email.trim()
        : '';
    if (!email) {
      throw new BadRequestException(
        'A profile email is required to deliver your data export. Add an email to your account and try again.',
      );
    }

    const zipBuffer = await this.buildZipArchive(bundle, locale);
    const sizeBytes = zipBuffer.length;

    let delivery: DataExportDelivery;
    try {
      if (sizeBytes <= MAX_ATTACHMENT_BYTES) {
        delivery = 'attachment';
        const attachmentBodyHtml = await this.branded.renderPdpaExport({
          locale,
          variant: 'attachment',
        });
        await this.emailService.sendEmail({
          to: email,
          subject: this.subjectFor(locale),
          html: attachmentBodyHtml,
          text: this.attachmentText(locale),
          attachments: [
            {
              filename: 'gogocash-data-export.zip',
              content: zipBuffer,
              contentType: 'application/zip',
            },
          ],
          tags: PDPA_EXPORT_EMAIL_TAGS,
        });
      } else {
        delivery = 'link';
        const objectKey = `${PDPA_EXPORT_OBJECT_PREFIX}${userId}/${Date.now()}-gogocash-data-export.zip`;
        await this.r2.uploadBuffer(objectKey, zipBuffer, 'application/zip');
        const downloadUrl = await this.r2.getSignedDownloadUrl(
          objectKey,
          SIGNED_URL_TTL_SECONDS,
        );
        const linkBodyHtml = await this.branded.renderPdpaExport({
          locale,
          variant: 'link',
          url: downloadUrl,
        });
        await this.emailService.sendEmail({
          to: email,
          subject: this.subjectFor(locale),
          html: linkBodyHtml,
          text: this.linkText(locale, downloadUrl),
          tags: PDPA_EXPORT_EMAIL_TAGS,
        });
      }
    } catch (error) {
      const mayHaveBeenDelivered = emailMayHaveBeenDelivered(error);
      await this.requestModel.create({
        userId: new Types.ObjectId(userId),
        requestedAt: new Date(),
        status: 'failed',
        sizeBytes,
        // #5722 (#5765 review L2): counted by `assertRateLimit` when true.
        mayHaveBeenDelivered,
      });
      if (mayHaveBeenDelivered) {
        throw exportEmailUnconfirmed(HttpStatus.SERVICE_UNAVAILABLE, error);
      }
      throw error;
    }

    const audit = await this.requestModel.create({
      userId: new Types.ObjectId(userId),
      requestedAt: new Date(),
      delivery,
      status: 'sent',
      sizeBytes,
    });

    // After durable audit row (status sent) — never on the failed path.
    if (this.analytics) {
      this.analytics
        .capture(
          'data_export_requested',
          { userId, distinctId: userId, platform: 'api' },
          { request_id: String(audit._id) },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for data_export_requested: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    }

    return {
      requestId: String(audit._id),
      status: 'sent',
      delivery,
    };
  }

  /**
   * One export a day. A failed send whose email may still have been delivered
   * counts too (#5722, #5765 review L2): the member most likely holds that
   * full copy of their data, so asking again must not mail a second one. When
   * the latest counted request is that failed send, the refusal says to check
   * the inbox, with the same code and words as the failure itself (founder
   * decision, 7 Nov 2026). A failed row written before #5722 has no
   * `mayHaveBeenDelivered` field and is not counted.
   */
  private async assertRateLimit(userId: string): Promise<void> {
    const since = new Date(Date.now() - RATE_LIMIT_MS);
    const recent = await this.requestModel
      .findOne({
        userId: new Types.ObjectId(userId),
        requestedAt: mongoose.trusted({ $gte: since }),
        $or: [{ status: 'sent' }, { mayHaveBeenDelivered: true }],
      })
      .sort({ requestedAt: -1 })
      .lean();
    if (
      recent &&
      recent.status !== 'sent' &&
      recent.mayHaveBeenDelivered === true
    ) {
      throw exportEmailUnconfirmed(HttpStatus.TOO_MANY_REQUESTS);
    }
    if (recent) {
      throw alreadyRequestedRefusal();
    }
  }

  /** Public for unit tests that assert zip entry names. */
  async buildZipArchive(
    bundle: PdpaDataBundle,
    locale: 'en' | 'th',
  ): Promise<Buffer> {
    const archiverModule: any = await import('archiver');
    const factory = archiverModule.default || archiverModule;
    const archive =
      typeof factory === 'function'
        ? factory('zip', { zlib: { level: 9 } })
        : new (archiverModule.ZipArchive || factory.ZipArchive)({
            zlib: { level: 9 },
          });
    const pass = new PassThrough();
    const chunks: Buffer[] = [];
    pass.on('data', (chunk: Buffer) => chunks.push(chunk));

    const done = new Promise<Buffer>((resolve, reject) => {
      pass.on('end', () => resolve(Buffer.concat(chunks)));
      pass.on('error', reject);
      archive.on('error', reject);
    });

    archive.pipe(pass);
    archive.append(JSON.stringify(bundle, null, 2), { name: 'data.json' });
    archive.append(this.summaryHtml(bundle, locale), { name: 'summary.html' });
    await archive.finalize();
    return done;
  }

  private subjectFor(locale: 'en' | 'th'): string {
    return locale === 'th'
      ? 'การส่งออกข้อมูล GoGoCash ของคุณ'
      : 'Your GoGoCash data export';
  }

  private attachmentText(locale: 'en' | 'th'): string {
    return locale === 'th'
      ? 'ไฟล์ ZIP การส่งออกข้อมูลของคุณแนบมากับอีเมลนี้'
      : 'Your data export ZIP is attached to this email.';
  }

  private linkText(locale: 'en' | 'th', url: string): string {
    return locale === 'th'
      ? `ดาวน์โหลดการส่งออกข้อมูลของคุณ (หมดอายุใน 24 ชั่วโมง): ${url}`
      : `Download your data export (expires in 24 hours): ${url}`;
  }

  private summaryHtml(bundle: PdpaDataBundle, locale: 'en' | 'th'): string {
    const title =
      locale === 'th'
        ? 'สรุปการส่งออกข้อมูล GoGoCash'
        : 'GoGoCash data export summary';
    const counts = [
      ['myCashbacks', bundle.myCashbacks.length],
      ['withdrawMethods', bundle.withdrawMethods.length],
      ['withdrawals', bundle.withdrawals.length],
      ['favoriteOffers', bundle.favoriteOffers.length],
      ['missionOrders', bundle.missionOrders.length],
      ['points', bundle.points.length],
      ['socialRewards', bundle.socialRewards.length],
      ['deeplinks', bundle.deeplinks.length],
      ['affiliateMintReservations', bundle.affiliateMintReservations.length],
      ['manualOfferActivations', bundle.manualOfferActivations.length],
      ['goGoPassMembership', bundle.goGoPassMembership ? 1 : 0],
      ['goGoPassEnrollment', bundle.goGoPassEnrollment ? 1 : 0],
      ['termsAcceptances', bundle.termsAcceptances.length],
      ['termsDecisions', bundle.termsDecisions.length],
      ['spendWallets', bundle.spendWallets.length],
      ['spendCategories', bundle.spendCategories.length],
      ['spendTxs', bundle.spendTxs.length],
      ['supportThreads', bundle.supportThreads.length],
      ['supportMessages', bundle.supportMessages.length],
      ['commerceOrders', bundle.commerceOrders.length],
      ['playIntegrityChallenges', bundle.playIntegrityChallenges.length],
      ['playIntegrityVerdicts', bundle.playIntegrityVerdicts.length],
      ['savedItems', bundle.savedItems.length],
      ['dailyCheckins', bundle.dailyCheckins.length],
      ['campaignUpdates', bundle.campaignUpdates.length],
      ['campaignUpdatesReadState', bundle.campaignUpdatesReadState ? 1 : 0],
      ['trackingTaps', bundle.trackingTaps.length],
      ['goGoPassBilling', bundle.goGoPassBilling.length],
      ['signIns', bundle.signIns.length],
    ] as const;
    const rows = counts.map(([k, n]) => `<li>${k}: ${n}</li>`).join('');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><ul>${rows}</ul><p>Full records are in data.json.</p></body></html>`;
  }
}
