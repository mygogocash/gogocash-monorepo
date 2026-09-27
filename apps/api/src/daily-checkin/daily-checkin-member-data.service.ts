import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { DAILY_CHECKIN_COUPON_SOURCE } from 'src/withdraw/daily-checkin-coupon-issuer';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

import {
  DailyCheckin,
  type DailyCheckinDocument,
} from './schemas/daily-checkin.schema';

export type DailyCheckinMemberExport = {
  dailyCheckins: Record<string, unknown>[];
  dailyCheckinCoupons: Record<string, unknown>[];
};

type Row = Record<string, unknown>;

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

/**
 * The member's own Daily Rewards records, for the two PDPA duties that are
 * hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Same pattern as
 * PlayIntegrityMemberDataService; I-api wires both call sites.
 *
 * Export is allowlisted field by field. Two things never leave:
 * - the coupon code, a bearer credential rather than data about the member
 *   (the member sees it in the app while it is usable);
 * - the ledger and source keys, which are internal idempotency identities.
 *
 * Erasure deletes every check-in row and every UNUSED member-assigned coupon
 * (a standing authorisation a deleted account has no use for, like a saved
 * withdraw method). A redeemed coupon stays: its redemption row belongs to
 * the retained withdraw history and references it.
 */
@Injectable()
export class DailyCheckinMemberDataService {
  constructor(
    @InjectModel(DailyCheckin.name)
    private readonly checkinModel: Model<DailyCheckinDocument>,
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
  ) {}

  async gatherForUser(userId: string): Promise<DailyCheckinMemberExport> {
    if (!Types.ObjectId.isValid(userId)) {
      return { dailyCheckins: [], dailyCheckinCoupons: [] };
    }
    const oid = new Types.ObjectId(userId);
    const [checkins, coupons] = await Promise.all([
      this.checkinModel.find({ user_id: oid }).sort({ day_key: 1 }).lean(),
      this.couponModel
        .find({ assigned_user_id: oid, source: DAILY_CHECKIN_COUPON_SOURCE })
        .sort({ createdAt: 1 })
        .lean(),
    ]);
    return {
      dailyCheckins: (checkins as unknown as Row[]).map((row) =>
        defined({
          dayKey: row.day_key,
          cycleDay: row.cycle_day,
          streakLength: row.streak_length,
          points: row.points,
          scheduleVersion: row.schedule_version,
          createdAt: row.createdAt,
        }),
      ),
      dailyCheckinCoupons: (coupons as unknown as Row[]).map((row) =>
        defined({
          discountMode: row.discount_mode,
          currency: row.currency,
          expiresAt: row.end_at,
          used:
            typeof row.quantity === 'number' &&
            Number(row.quantity_used ?? 0) >= row.quantity,
          createdAt: row.createdAt,
        }),
      ),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(
    userId: Types.ObjectId,
  ): Promise<{ checkins: number; coupons: number }> {
    const [checkins, coupons] = await Promise.all([
      this.checkinModel.deleteMany({ user_id: userId }),
      this.couponModel.deleteMany({
        assigned_user_id: userId,
        source: DAILY_CHECKIN_COUPON_SOURCE,
        quantity_used: { $lt: 1 },
      }),
    ]);
    return {
      checkins: checkins.deletedCount ?? 0,
      coupons: coupons.deletedCount ?? 0,
    };
  }
}
