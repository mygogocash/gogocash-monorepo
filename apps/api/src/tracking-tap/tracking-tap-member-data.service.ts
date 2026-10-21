import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { TrackingTap } from './schemas/tracking-tap.schema';

export type TrackingTapMemberExport = {
  trackingTaps: Record<string, unknown>[];
};

type Row = Record<string, unknown>;

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

/**
 * The member's own tracking-tap rows (#2873), for the two PDPA duties that are
 * hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Same pattern as
 * PlayIntegrityMemberDataService.
 *
 * The retention TTL (90 days, or by order status since #3109) is not an
 * erasure. A member who deletes their account must not keep tap rows until
 * then, so the erasure deletes them all, including taps kept for a Pending
 * order.
 *
 * Export is allowlisted field by field, like every other PDPA section: a
 * column added to `tracking_taps` later cannot ride along by default. The row
 * id and the member id are internal and are not exported.
 */
@Injectable()
export class TrackingTapMemberDataService {
  constructor(
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
  ) {}

  async gatherForUser(userId: string): Promise<TrackingTapMemberExport> {
    if (!Types.ObjectId.isValid(userId)) return { trackingTaps: [] };
    const rows = await this.tapModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ occurred_at: 1 })
      .lean();
    return {
      trackingTaps: (rows as unknown as Row[]).map((row) => this.pick(row)),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(userId: Types.ObjectId): Promise<{ taps: number }> {
    const result = await this.tapModel.deleteMany({ user_id: userId });
    return { taps: result.deletedCount ?? 0 };
  }

  private pick(row: Row): Row {
    return defined({
      occurredAt: row.occurred_at,
      flow: row.flow,
      partner: row.partner,
      offerId: row.offer_id,
      merchantId: row.merchant_id,
      shopId: row.shop_id,
      countries: row.countries,
      result: row.result,
      failureCode: row.failure_code,
      httpStatus: row.http_status,
      upstreamStatus: row.upstream_status,
      latencyMs: row.latency_ms,
      // #3096 — the app build that made the tap: a platform and a version.
      clientPlatform: row.client_platform,
      clientVersion: row.client_version,
    });
  }
}
