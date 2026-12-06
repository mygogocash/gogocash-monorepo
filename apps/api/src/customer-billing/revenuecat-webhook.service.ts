import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { parseRevenueCatWebhookEvent } from './revenuecat-webhook-event';
import { RevenueCatWebhookInboxPort } from './revenuecat-webhook-inbox.port';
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

@Injectable()
export class RevenueCatWebhookService {
  private readonly logger = new Logger(RevenueCatWebhookService.name);

  constructor(
    /** #6404 Part 5: the inbox, through its data-access port. */
    private readonly inbox: RevenueCatWebhookInboxPort,
    private readonly entitlements: CustomerEntitlementService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
    private readonly indexReadiness: GoGoPassIndexReadinessService,
    /**
     * #4069 billing ledger (GOGOPASS_BILLING_LEDGER_ENABLED, default off).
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
    let existing = await this.inbox.findEvent(event.eventId);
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
      const inserted = await this.inbox.insertReceived({
        body_sha256: bodyHash,
        event_id: event.eventId,
        event_type: event.eventType,
      });
      if (inserted === 'duplicate') {
        existing = await this.inbox.findEvent(event.eventId);
        if (!existing || existing.body_sha256 !== bodyHash) {
          throw new ConflictException(
            'Membership webhook event id was reused with different content.',
          );
        }
      }
    }

    const now = input.now ?? new Date();
    const processingLeaseId = randomUUID();
    const claimed = await this.inbox.claim({
      eventId: event.eventId,
      leaseId: processingLeaseId,
      now,
      expiresAt: new Date(now.getTime() + WEBHOOK_PROCESSING_LEASE_MS),
    });
    if (!claimed) {
      const current = await this.inbox.findEvent(event.eventId);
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
    let inboxStatus: 'processed' | 'unmatched';
    try {
      const statuses = await this.entitlements.syncByAppUserIds(
        event.appUserIds,
        now,
      );
      inboxStatus = statuses.length > 0 ? 'processed' : 'unmatched';
      if (ledgerRecorded) {
        await this.inbox.settle({
          eventId: event.eventId,
          leaseId: processingLeaseId,
          status: inboxStatus,
          processedAt: now,
        });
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
      // The entitlement is reconciled, but the billing row is missing and the
      // inbox keeps only a body hash, so nothing could replay it later. Fail
      // the event so RevenueCat redelivers the same event id: the ledger's
      // unique event id makes the redelivery a no-op there, and the sync is
      // idempotent.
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
    await this.inbox.settleFailed({
      eventId,
      leaseId: processingLeaseId,
      failureCode: code,
    });
  }

  /**
   * The ledger is a reported record, never an entitlement input. Returns
   * false when a row it should hold was not written (`failed`, `not_ready`,
   * or a throw), so the caller fails the event for redelivery after the sync.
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
