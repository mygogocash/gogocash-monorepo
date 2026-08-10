import {
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Model } from 'mongoose';
import { CustomerEntitlementService } from './customer-entitlement.service';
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

@Injectable()
export class RevenueCatWebhookService {
  constructor(
    @InjectModel(RevenueCatWebhookInbox.name)
    private readonly inboxModel: Model<RevenueCatWebhookInbox>,
    private readonly entitlements: CustomerEntitlementService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
    private readonly indexReadiness: GoGoPassIndexReadinessService,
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
    try {
      const statuses = await this.entitlements.syncByAppUserIds(
        event.appUserIds,
        now,
      );
      const inboxStatus = statuses.length > 0 ? 'processed' : 'unmatched';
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
      return { duplicate: false, received: true, status: inboxStatus };
    } catch (error) {
      await this.inboxModel
        .updateOne(
          {
            event_id: event.eventId,
            processing_lease_id: processingLeaseId,
            status: 'processing',
          },
          {
            $set: {
              failure_code: failureCode(error),
              status: 'failed',
            },
            $unset: {
              processing_expires_at: '',
              processing_lease_id: '',
              processing_started_at: '',
            },
          },
        )
        .exec();
      throw error;
    }
  }
}
