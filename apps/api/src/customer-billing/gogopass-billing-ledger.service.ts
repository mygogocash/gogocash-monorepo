import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { User } from 'src/user/schemas/user.schema';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import { parseRevenueCatBillingEvent } from './gogopass-billing-ledger.event';
import {
  GOGOPASS_BILLING_LEDGER_OPTIONS,
  type GoGoPassBillingLedgerOptions,
} from './gogopass-billing-ledger.options';
import {
  gogopassIndexMatches,
  revenueCatAppUserIdLookup,
  type GoGoPassIndexInfo,
} from './gogopass-index.contract';
import {
  countGoGoPassNetRefunds,
  goGoPassRefundBarReached,
} from './gogopass-trial-benefit.policy';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

export type GoGoPassBillingLedgerWriteOutcome =
  'disabled' | 'duplicate' | 'failed' | 'ignored' | 'not_ready' | 'recorded';

/** A positive readiness answer is reused this long; a negative one never is. */
const READINESS_CACHE_MS = 5 * 60 * 1_000;

function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'UnknownError';
}

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

/**
 * Shadow writer for the GoGoPass billing ledger (brief §5.3).
 *
 * Contract with the webhook: `recordWebhookEvent` NEVER throws. The ledger is
 * a reported record for reconciliation and finance; it must not fail a
 * webhook, block a projection, or change an entitlement. Idempotency is the
 * unique (store, store_transaction_id, event_type) index, so the writer
 * refuses to write at all while that index is not attested live.
 *
 * Logs carry the event type and an error class name only: never the payload,
 * app user id, transaction id or error message (which can echo them).
 *
 * Refund review (owner rule "2+ refunds = no future trial benefits + ops
 * review"): after a refund row for a known member is written, or found
 * already written on a redelivery, the member's net refunds are counted with
 * the trial policy's own counter. At 2 or more one ops alert is dispatched,
 * keyed by the account, so the ops-alert ledger sends it once ever however
 * many refunds or redeliveries follow; a crash between the row and the alert
 * is healed by the redelivery. Neither step can change the ledger outcome.
 */
@Injectable()
export class GoGoPassBillingLedgerService {
  private readonly logger = new Logger(GoGoPassBillingLedgerService.name);
  private readyUntil = 0;

  constructor(
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @Inject(GOGOPASS_BILLING_LEDGER_OPTIONS)
    private readonly options: GoGoPassBillingLedgerOptions,
    // Optional so the migration fixtures keep constructing the writer alone;
    // CustomerBillingModule imports OpsAlertModule, which provides it.
    @Optional()
    private readonly opsAlerts?: OpsAlertService,
  ) {}

  async recordWebhookEvent(
    payload: unknown,
    receivedAt: Date,
  ): Promise<GoGoPassBillingLedgerWriteOutcome> {
    if (this.options.ledgerMode === 'off') return 'disabled';
    const parsed = parseRevenueCatBillingEvent(payload, receivedAt);
    if (parsed.kind === 'ignored') return 'ignored';
    const eventType = parsed.row.event_type;
    try {
      if (!(await this.indexesReady(receivedAt))) {
        this.logger.warn(
          `GoGoPass billing ledger skipped ${eventType}: ledger indexes are not ready. Run migrate:gogopass-billing-ledger.`,
        );
        return 'not_ready';
      }
      const member = await this.resolveMember(parsed.appUserIds);
      let outcome: 'duplicate' | 'recorded' = 'recorded';
      try {
        await this.ledgerModel.create({
          ...parsed.row,
          ...(member
            ? { app_user_id: member.appUserId, user_id: member.userId }
            : {}),
        });
      } catch (error) {
        if ((error as { code?: unknown })?.code !== 11000) throw error;
        outcome = 'duplicate';
      }
      if (eventType === 'refund' && member) {
        await this.reviewRefunds(member.userId, receivedAt);
      }
      return outcome;
    } catch (error) {
      this.logger.warn(
        `GoGoPass billing ledger write failed for ${eventType}: ${errorName(error)}`,
      );
      return 'failed';
    }
  }

  /** Never throws: the refund row is the record; the alert is best effort. */
  private async reviewRefunds(
    userId: Types.ObjectId,
    receivedAt: Date,
  ): Promise<void> {
    if (!this.opsAlerts) return;
    try {
      const netRefunds = await countGoGoPassNetRefunds(this.ledgerModel.db, {
        userId,
      });
      if (!goGoPassRefundBarReached(netRefunds)) return;
      const memberId = userId.toHexString();
      await this.opsAlerts.dispatch({
        event: 'ops.gogopass.refund_abuse_review',
        occurrenceId: `refund_review:${memberId}`,
        vars: {
          count: String(netRefunds),
          occurredAt: receivedAt.toISOString(),
          reference: memberId,
          userRef: memberId.slice(-6),
        },
      });
    } catch (error) {
      this.logger.warn(
        `GoGoPass refund review could not run: ${errorName(error)}`,
      );
    }
  }

  private async indexesReady(now: Date): Promise<boolean> {
    if (this.readyUntil > now.getTime()) return true;
    let indexes: GoGoPassIndexInfo[];
    try {
      indexes =
        (await this.ledgerModel.collection.indexes()) as GoGoPassIndexInfo[];
    } catch (error) {
      if (namespaceMissing(error)) return false;
      throw error;
    }
    const ready = GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.every((required) =>
      indexes.some((index) => gogopassIndexMatches(index, required)),
    );
    this.readyUntil = ready ? now.getTime() + READINESS_CACHE_MS : 0;
    return ready;
  }

  /** The member only when exactly one account holds one of the event's ids. */
  private async resolveMember(
    appUserIds: readonly string[],
  ): Promise<{ appUserId: string; userId: Types.ObjectId } | null> {
    if (appUserIds.length === 0) return null;
    const users = (await this.userModel
      .find({ revenuecat_app_user_id: revenueCatAppUserIdLookup(appUserIds) })
      .select('_id revenuecat_app_user_id')
      .limit(2)
      .lean()
      .exec()) as Array<{ _id?: unknown; revenuecat_app_user_id?: unknown }>;
    if (users.length !== 1) return null;
    const [user] = users;
    if (
      !isValidObjectId(user._id) ||
      typeof user.revenuecat_app_user_id !== 'string' ||
      !user.revenuecat_app_user_id
    ) {
      return null;
    }
    return {
      appUserId: user.revenuecat_app_user_id,
      userId: new Types.ObjectId(String(user._id)),
    };
  }
}
