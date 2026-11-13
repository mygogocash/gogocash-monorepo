import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { MissingOrderTrackedStatus } from '@gogocash/contracts';
import { Model, Types } from 'mongoose';

import {
  TRACKED_ORDER_PROJECTION,
  combinedTrackedOrderStatus,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
} from 'src/offer/missing-order-tracked-order';
import {
  claimReasonFromConversionTypes,
  type MissingOrderRejectionReason,
} from 'src/offer/missing-order-rejection-reason';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

/**
 * #3115 — the partner record decides a missing-order claim (owner decision,
 * 2 Oct 2026).
 *
 * Admin never approves or rejects a claim. A claim is Confirmed or Rejected
 * only by the partner's own record for its order, as soon as that record
 * appears: one of the claimant's own conversions whose merchant order is the
 * claim's order. The conversion's `user_id` comes from the member tag the
 * partner reported (`aff_sub` = `user_id:<id>`), and the read below is scoped
 * to the claimant, so a record tagged to anyone else, or to no one, is never
 * linked. Those claims stay where they are, on the team's list; a held
 * untagged Involve order goes through the reviewed claim-attach (#3103) and
 * links here on the next run once the claimant is on it.
 *
 * Which value on a conversion IS the shop's order is read by the
 * merchant-order identity (#3093), the same reading the repeat-claim guard
 * (#3094) uses, so a Shopee checkout id or a sibling order never counts.
 *
 * MONEY. Nothing here moves money. It writes the claim's own status and its
 * link fields and nothing else: the cashback is the conversion's, and the
 * conversion lifecycle pays it exactly as it would without a claim.
 *
 * FORWARD ONLY AND IDEMPOTENT. Only claims still waiting for the partner are
 * read (New or Sent to partner). Each write is a compare-and-set on the status
 * that was read, so a claim an admin moved meanwhile, or one another run
 * already decided, is left alone. A decided claim is never read again, and a
 * run that finds nothing new writes nothing.
 */

/**
 * Opt-in switch. Only the literal `1` writes; `dry-run` reads and logs the
 * counts a write would make and writes nothing; anything else is off.
 */
export const MISSING_ORDER_PARTNER_RECORD_SYNC_ENV =
  'MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED';

export type PartnerRecordSyncMode = 'off' | 'dry-run' | 'apply';

export function partnerRecordSyncMode(
  raw: string | undefined = process.env[MISSING_ORDER_PARTNER_RECORD_SYNC_ENV],
): PartnerRecordSyncMode {
  if (raw === '1') return 'apply';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/** `resolved_by` on a claim the partner's own record decided. */
const PARTNER_RECORD_RESOLVER = 'partner_record';

/** Claims still waiting for the partner's answer (legacy `investigating` too). */
const OPEN_CLAIM_STATUSES = [
  'pending',
  'under_review',
  'investigating',
] as const;

/**
 * Claims read per run. Open claims number in the hundreds; a backlog larger
 * than this is finished by the next runs (oldest first) and logged as capped.
 */
const CLAIM_READ_LIMIT = 1_000;

/** One order is a handful of order lines; the identity keeps the real ones. */
const RECORD_READ_LIMIT = 20;

const CLAIM_FIELDS =
  '_id user_id order_id orderId status partner_record_status partner_record_conversion_ids partner_record_linked_at';

export type PartnerRecordDecision = {
  /** The partner's conversion ids for the order, sorted. */
  conversionIds: string[];
  /** The record's own status, in the closed set the member is told. */
  recordStatus: MissingOrderTrackedStatus;
  /** The claim's new status, or null while the partner has not answered. */
  outcome: 'approved' | 'rejected' | null;
  /** Why the partner rejected the claim, in the owner's reasons; null otherwise. */
  rejectionReason: MissingOrderRejectionReason | null;
};

/**
 * What the claimant's own records for the order say. Pure. One order can be
 * several order lines: Confirmed when any line is approved (or paid),
 * Rejected when every line is rejected, otherwise still waiting.
 */
export function decidePartnerRecord(
  records: readonly Record<string, unknown>[],
): PartnerRecordDecision | null {
  if (records.length === 0) return null;
  const recordStatus = combinedTrackedOrderStatus(
    records.map((record) => record.conversion_status),
  );
  const conversionIds = [
    ...new Set(
      records
        .map((record) => String(record.conversion_id ?? '').trim())
        .filter(Boolean),
    ),
  ].sort();
  const outcome = recordStatus === 'pending' ? null : recordStatus;
  return {
    conversionIds,
    recordStatus,
    outcome,
    rejectionReason:
      outcome === 'rejected'
        ? claimReasonFromConversionTypes(
            records.map((record) => record.rejection_reason_type),
          )
        : null,
  };
}

export type PartnerRecordSyncResult = {
  /** Open claims read. */
  checked: number;
  /** Claims whose link changed (first link, new status or new ids). */
  linked: number;
  confirmed: number;
  rejected: number;
  /** Claims already linked exactly as the record says. */
  unchanged: number;
  /** Claims an admin or another run moved between the read and the write. */
  raced: number;
  /** Claims whose records could not be read; retried next run. */
  failed: number;
  /** True when more open claims exist than one run reads. */
  capped: boolean;
};

type ClaimRow = {
  _id: Types.ObjectId;
  user_id?: unknown;
  order_id?: unknown;
  orderId?: unknown;
  status?: string;
  partner_record_status?: string | null;
  partner_record_conversion_ids?: string[] | null;
  partner_record_linked_at?: Date | null;
};

function sameIds(left: readonly string[] | null | undefined, right: string[]) {
  const stored = [...(left ?? [])].sort();
  return (
    stored.length === right.length &&
    stored.every((id, index) => id === right[index])
  );
}

function toObjectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  return typeof value === 'string' && Types.ObjectId.isValid(value)
    ? new Types.ObjectId(value)
    : null;
}

@Injectable()
export class MissingOrderPartnerRecordSync {
  private readonly logger = new Logger(MissingOrderPartnerRecordSync.name);

  constructor(
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {}

  async run(options: {
    apply: boolean;
    now?: Date;
  }): Promise<PartnerRecordSyncResult> {
    const now = options.now ?? new Date();
    const result: PartnerRecordSyncResult = {
      checked: 0,
      linked: 0,
      confirmed: 0,
      rejected: 0,
      unchanged: 0,
      raced: 0,
      failed: 0,
      capped: false,
    };
    const claims = (await this.claimModel
      // Legacy `investigating` is outside the schema enum, hence the cast.
      .find({ status: { $in: [...OPEN_CLAIM_STATUSES] } } as never)
      .select(CLAIM_FIELDS)
      .sort({ createdAt: 1 })
      .limit(CLAIM_READ_LIMIT + 1)
      .lean()
      .exec()) as unknown as ClaimRow[];
    result.capped = claims.length > CLAIM_READ_LIMIT;

    for (const claim of claims.slice(0, CLAIM_READ_LIMIT)) {
      result.checked += 1;
      let decision: PartnerRecordDecision | null;
      try {
        decision = await this.recordFor(claim);
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `Partner-record sync could not read the record for claim ${String(claim._id)}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        continue;
      }
      if (!decision) continue;

      const set: Record<string, unknown> = {};
      if (decision.outcome) {
        set.status = decision.outcome;
        set.resolved_at = now;
        set.resolved_by = PARTNER_RECORD_RESOLVER;
      }
      if (decision.outcome === 'rejected') {
        set.rejection_reason_type = decision.rejectionReason;
      }
      if (claim.partner_record_status !== decision.recordStatus) {
        set.partner_record_status = decision.recordStatus;
      }
      if (
        !sameIds(claim.partner_record_conversion_ids, decision.conversionIds)
      ) {
        set.partner_record_conversion_ids = decision.conversionIds;
      }
      if (Object.keys(set).length === 0) {
        result.unchanged += 1;
        continue;
      }
      // Status and ids are written together, so every write carries both.
      set.partner_record_status = decision.recordStatus;
      set.partner_record_conversion_ids = decision.conversionIds;
      if (!claim.partner_record_linked_at) set.partner_record_linked_at = now;

      if (options.apply) {
        const write = await this.claimModel
          .updateOne({ _id: claim._id, status: claim.status } as never, {
            $set: set,
          })
          .exec();
        if (write.matchedCount === 0) {
          result.raced += 1;
          continue;
        }
      }
      result.linked += 1;
      if (decision.outcome === 'approved') result.confirmed += 1;
      if (decision.outcome === 'rejected') result.rejected += 1;
    }
    return result;
  }

  /** The claimant's own records whose merchant order is this claim's order. */
  private async recordFor(
    claim: ClaimRow,
  ): Promise<PartnerRecordDecision | null> {
    const orderNumber = normalizeClaimOrderNumber(
      claim.order_id ?? claim.orderId,
    );
    const userId = toObjectId(claim.user_id);
    if (!orderNumber || !userId) return null;
    const candidates = (await this.conversionModel
      .find(trackedOrderFilter(userId, orderNumber) as never)
      // The rejected line's sorted reason travels to the claim (owner, 13 Nov 2026).
      .select(`${TRACKED_ORDER_PROJECTION} rejection_reason_type`)
      .sort({ datetime_conversion: -1 })
      .limit(RECORD_READ_LIMIT)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return decidePartnerRecord(
      candidates.filter((row) => trackedOrderIdentity(row, orderNumber)),
    );
  }
}
