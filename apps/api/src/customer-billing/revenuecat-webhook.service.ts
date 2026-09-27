import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Model } from 'mongoose';
import {
  CustomerEntitlementService,
  type GoGoPassSyncHint,
} from './customer-entitlement.service';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { parseRevenueCatWebhookEvent } from './revenuecat-webhook-event';
import {
  RevenueCatWebhookInbox,
  type RevenueCatWebhookInboxDocument,
} from './schemas/revenuecat-webhook-inbox.schema';
import {
  RevenueCatWebhookSignatureError,
  verifyRevenueCatWebhookSignature,
} from './revenuecat-webhook-signature';
import { REVENUECAT_OPTIONS, type RevenueCatOptions } from './revenuecat.types';

const WEBHOOK_PROCESSING_LEASE_MS = 10 * 60 * 1_000;

function secureStringEqual(expected: string, actual: string): boolean {
  const expectedDigest = createHash('sha256').update(expected).digest();
  const actualDigest = createHash('sha256').update(actual).digest();
  return timingSafeEqual(expectedDigest, actualDigest);
}

function failureCode(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'UnknownError';
}

/** Inbox failure code for a verified event whose ledger row was not written. */
const LEDGER_WRITE_FAILED = 'LedgerWriteFailed';

function eventRecord(payload: unknown): Record<string, unknown> | null {
  const root =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const event = root?.event;
  return event !== null && typeof event === 'object' && !Array.isArray(event)
    ? (event as Record<string, unknown>)
    : null;
}

function productId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 255 ? trimmed : undefined;
}

/**
 * The plan change a verified PRODUCT_CHANGE reports (brief section 6). It is
 * a hint only: the projection stores a pending change solely while the
 * signed pull still shows the old product in effect.
 */
function syncHint(payload: unknown): GoGoPassSyncHint | undefined {
  const event = eventRecord(payload);
  if (event?.type !== 'PRODUCT_CHANGE') return undefined;
  const toProductId = productId(event.new_product_id);
  if (!toProductId) return undefined;
  const fromProductId = productId(event.product_id);
  return {
    productChange: { ...(fromProductId ? { fromProductId } : {}), toProductId },
  };
}

@Injectable()
export class RevenueCatWebhookService {
  private readonly logger = new Logger(RevenueCatWebhookService.name);

  constructor(
    @InjectModel(RevenueCatWebhookInbox.name)
    private readonly inboxModel: Model<RevenueCatWebhookInbox>,
    private readonly entitlements: CustomerEntitlementService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
    private readonly indexReadiness: GoGoPassIndexReadinessService,
    /**
     * Shadow billing ledger (GOGOPASS_BILLING_LEDGER_ENABLED, default off).
     * @Optional() so a missing writer means the webhook runs exactly as before.
     */
    @Optional()
    private readonly billingLedger?: GoGoPassBillingLedgerService,
  ) {}

  async handle(input: {
    authorization?: string;
    now?: Date;
    payload: unknown;
    rawBody: Buffer;
    signature?: string;
  }) {
    if (!this.options.enabled) {
      throw new ServiceUnavailableException(
        'Membership webhooks are temporarily unavailable.',
      );
    }
    if (
      !input.authorization ||
      !secureStringEqual(
        this.options.webhookAuthorization,
        input.authorization.trim(),
      )
    ) {
      throw new UnauthorizedException(
        'Invalid membership webhook credentials.',
      );
    }
    try {
      verifyRevenueCatWebhookSignature({
        rawBody: input.rawBody,
        secret: this.options.webhookHmacSecret,
        signature: input.signature ?? '',
        now: input.now,
      });
    } catch (error) {
      if (error instanceof RevenueCatWebhookSignatureError) {
        throw new UnauthorizedException(
          'Invalid membership webhook signature.',
        );
      }
      throw error;
    }
    await this.indexReadiness.assertReady();

    const event = parseRevenueCatWebhookEvent(input.payload);
    const bodyHash = createHash('sha256').update(input.rawBody).digest('hex');
    let existing = (await this.inboxModel
      .findOne({ event_id: event.eventId })
      .exec()) as RevenueCatWebhookInboxDocument | null;
    if (existing) {
      if (existing.body_sha256 !== bodyHash) {
        throw new ConflictException(
          'Membership webhook event id was reused with different content.',
        );
      }
      if (existing.status === 'processed' || existing.status === 'unmatched') {
        return {
          duplicate: true,
          received: true,
          status: existing.status,
        };
      }
    } else {
      try {
        existing = (await this.inboxModel.create({
          body_sha256: bodyHash,
          event_id: event.eventId,
          event_type: event.eventType,
          status: 'received',
        })) as RevenueCatWebhookInboxDocument;
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
        existing = (await this.inboxModel
          .findOne({ event_id: event.eventId })
          .exec()) as RevenueCatWebhookInboxDocument | null;
        if (!existing || existing.body_sha256 !== bodyHash) {
          throw new ConflictException(
            'Membership webhook event id was reused with different content.',
          );
        }
      }
    }

    const now = input.now ?? new Date();
    const processingLeaseId = randomUUID();
    const claimed = (await this.inboxModel
      .findOneAndUpdate(
        {
          event_id: event.eventId,
          $or: [
            { status: { $in: ['received', 'failed'] } },
            {
              processing_expires_at: { $lte: now },
              status: 'processing',
            },
          ],
        },
        {
          $set: {
            processing_expires_at: new Date(
              now.getTime() + WEBHOOK_PROCESSING_LEASE_MS,
            ),
            processing_lease_id: processingLeaseId,
            processing_started_at: now,
            status: 'processing',
          },
          $unset: { failure_code: '', processed_at: '' },
        },
        { returnDocument: 'after', runValidators: true },
      )
      .lean()
      .exec()) as RevenueCatWebhookInboxDocument | null;
    if (!claimed) {
      const current = (await this.inboxModel
        .findOne({ event_id: event.eventId })
        .exec()) as RevenueCatWebhookInboxDocument | null;
      if (current && current.body_sha256 !== bodyHash) {
        throw new ConflictException(
          'Membership webhook event id was reused with different content.',
        );
      }
      if (current?.status === 'processed' || current?.status === 'unmatched') {
        return {
          duplicate: true,
          received: true,
          status: current.status,
        };
      }
      throw new ServiceUnavailableException(
        'Membership webhook reconciliation is already in progress.',
      );
    }
    const ledgerRecorded = await this.recordBillingLedger(input.payload, now);
    const hint = syncHint(input.payload);
    let inboxStatus: 'processed' | 'unmatched';
    try {
      const statuses = hint
        ? await this.entitlements.syncByAppUserIds(event.appUserIds, now, hint)
        : await this.entitlements.syncByAppUserIds(event.appUserIds, now);
      inboxStatus = statuses.length > 0 ? 'processed' : 'unmatched';
      if (ledgerRecorded) {
        await this.inboxModel
          .updateOne(
            {
              event_id: event.eventId,
              processing_lease_id: processingLeaseId,
              status: 'processing',
            },
            {
              $set: { processed_at: now, status: inboxStatus },
              $unset: {
                failure_code: '',
                processing_expires_at: '',
                processing_lease_id: '',
                processing_started_at: '',
              },
            },
          )
          .exec();
      }
    } catch (error) {
      await this.markFailed(
        event.eventId,
        processingLeaseId,
        failureCode(error),
      );
      throw error;
    }
    if (!ledgerRecorded) {
      // The entitlement is reconciled, but the ledger row (possibly a refund
      // the 2+ refunds rule counts) is missing, and the inbox keeps only a
      // body hash, so nothing could replay it later. Fail the event so
      // RevenueCat redelivers it: the unique (store, transaction, event type)
      // key dedupes the ledger and the projection is idempotent.
      await this.markFailed(
        event.eventId,
        processingLeaseId,
        LEDGER_WRITE_FAILED,
      );
      throw new ServiceUnavailableException(
        'Membership billing record is not written yet; retry the event.',
      );
    }
    return { duplicate: false, received: true, status: inboxStatus };
  }

  private async markFailed(
    eventId: string,
    processingLeaseId: string,
    code: string,
  ): Promise<void> {
    await this.inboxModel
      .updateOne(
        {
          event_id: eventId,
          processing_lease_id: processingLeaseId,
          status: 'processing',
        },
        {
          $set: { failure_code: code, status: 'failed' },
          $unset: {
            processing_expires_at: '',
            processing_lease_id: '',
            processing_started_at: '',
          },
        },
      )
      .exec();
  }

  /**
   * The ledger is a reported record, never an entitlement input: it runs only
   * after authentication, HMAC verification and the inbox claim, and it can
   * never block or change reconciliation. Returns false when a row the ledger
   * should hold was not written (`failed`, `not_ready`, or an unexpected
   * throw), so the caller fails the event for redelivery after the sync.
   */
  private async recordBillingLedger(
    payload: unknown,
    now: Date,
  ): Promise<boolean> {
    if (!this.billingLedger) return true;
    try {
      const outcome = await this.billingLedger.recordWebhookEvent(payload, now);
      return outcome !== 'failed' && outcome !== 'not_ready';
    } catch (error) {
      this.logger.warn(
        `GoGoPass billing ledger threw unexpectedly: ${failureCode(error)}`,
      );
      return false;
    }
  }
}
