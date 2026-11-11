import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import { parseRevenueCatBillingEvent } from './gogopass-billing-ledger.event';
import {
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from './gogopass-index.contract';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

export type GoGoPassBillingLedgerWriteOutcome =
  'disabled' | 'duplicate' | 'failed' | 'ignored' | 'not_ready' | 'recorded';

/** A positive readiness answer is reused this long; a negative one never is. */
const READINESS_CACHE_MS = 5 * 60 * 1_000;

/** #4069: the billing ledger records nothing unless this is exactly `1`. */
export function isGoGoPassBillingLedgerEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.GOGOPASS_BILLING_LEDGER_ENABLED === '1';
}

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
 * Writer for the GoGoPass billing ledger (#4069, D21).
 *
 * `recordWebhookEvent` never throws. It runs only after the webhook's
 * Authorization check, HMAC verification and inbox claim. Idempotency is the
 * unique event id index (and a second unique fence on store transaction and
 * event type), so it refuses to write while those indexes are not in place.
 * Logs carry the event type and an error class name only: never the payload,
 * app user id, transaction id or error message.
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
  ) {}

  async recordWebhookEvent(
    payload: unknown,
    receivedAt: Date,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<GoGoPassBillingLedgerWriteOutcome> {
    if (!isGoGoPassBillingLedgerEnabled(env)) return 'disabled';
    const parsed = parseRevenueCatBillingEvent(payload, receivedAt);
    if (parsed.kind === 'ignored') return 'ignored';
    const eventType = parsed.row.event_type;
    try {
      if (!(await this.indexesReady(receivedAt))) {
        this.logger.warn(
          `GoGoPass billing ledger skipped ${eventType}: its indexes are not in place. Run migrate:gogopass-billing-ledger.`,
        );
        return 'not_ready';
      }
      const member = await this.resolveMember(parsed.appUserIds);
      try {
        await this.ledgerModel.create({
          ...parsed.row,
          ...(member ? { app_user_id: member.appUserId } : {}),
          ...(member?.userId ? { user_id: member.userId } : {}),
        });
        return 'recorded';
      } catch (error) {
        if ((error as { code?: unknown })?.code !== 11000) throw error;
        return 'duplicate';
      }
    } catch (error) {
      this.logger.warn(
        `GoGoPass billing ledger write failed for ${eventType}: ${errorName(error)}`,
      );
      return 'failed';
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

  /**
   * The one account that holds one of the event's ids, or null when none or
   * several do. The row then carries that account's own RevenueCat id, even
   * when the event named it only through an alias. The member link
   * (`userId`) stays off while the account is pending deletion, and an erased
   * account gets neither. A member who cancels the deletion still reads those
   * rows by their RevenueCat id, and the erasure clears them by the same id
   * (gogopassBillingMemberRowsFilter).
   */
  private async resolveMember(
    appUserIds: readonly string[],
  ): Promise<{ appUserId: string; userId: Types.ObjectId | null } | null> {
    if (appUserIds.length === 0) return null;
    // Exactly one account must hold one of the event's ids, deletion or not.
    const users = (await this.userModel
      .find({
        revenuecat_app_user_id: mongoose.trusted({ $in: [...appUserIds] }),
      })
      .select('_id revenuecat_app_user_id deletion_requested_at anonymized_at')
      .limit(2)
      .lean()
      .exec()) as Array<{
      _id?: unknown;
      anonymized_at?: unknown;
      deletion_requested_at?: unknown;
      revenuecat_app_user_id?: unknown;
    }>;
    if (users.length !== 1) return null;
    const [user] = users;
    if (user.anonymized_at) return null;
    if (
      !isValidObjectId(user._id) ||
      typeof user.revenuecat_app_user_id !== 'string' ||
      !user.revenuecat_app_user_id
    ) {
      return null;
    }
    return {
      appUserId: user.revenuecat_app_user_id,
      userId: user.deletion_requested_at
        ? null
        : new Types.ObjectId(String(user._id)),
    };
  }
}
