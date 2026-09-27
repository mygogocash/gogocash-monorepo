import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession } from 'mongoose';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
// Stable path at the base commit; it re-exports the shared day authority, so
// this slice does not depend on the order in which the day helper lands.
import { bangkokDayKey } from 'src/ads/rewarded-ads-day';
import {
  WithdrawFeeCoupon,
  type WithdrawFeeCouponSource,
} from './schemas/withdraw-fee-coupon.schema';

/**
 * Daily Rewards free-withdrawal coupon (owner decisions D6/D7, 2026-09-27).
 *
 * One `waive` coupon per completed 7-day cycle, bound to the member through
 * `assigned_user_id`, valid until the Bangkok end of day of issue + TTL, and at
 * most one unused at a time. Eligibility (verified phone, no scheduled
 * deletion, the member's lane) and the `DAILY_CHECKIN_COUPON_ENABLED` brake
 * are decided by the caller (the check-in claim) before `issue` is reached.
 *
 * The code is a bearer secret. It is returned only to the owner and never
 * written to logs, analytics, or the admin activity trail.
 */

export const DAILY_CHECKIN_COUPON_SOURCE: WithdrawFeeCouponSource =
  'daily_checkin';

const CODE_PREFIX = 'FREEWD';
// Crockford base32: no I, L, O or U, so a code survives being read aloud.
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
// 10 characters x 5 bits = 50 random bits. Alphanumeric only: the customer
// coupon DTOs accept `^[A-Za-z0-9]+$`, so a separator would make the coupon
// unredeemable.
const CODE_RANDOM_LENGTH = 10;
const CODE_PATTERN = /^FREEWD[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/;

/** D6: THB bank transfer only in v1; other lanes get points only. */
const SUPPORTED_CURRENCIES: readonly string[] = ['THB'];
const MAX_TTL_DAYS = 365;
/** D6: a coupon restored by an admin reject keeps at least this long. */
const RESTORE_MIN_DAYS = 7;
const CYCLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const COUPON_NAME = 'Free withdrawal (Daily Rewards)';

export type DailyCheckinCouponSummary = {
  id: string;
  code: string;
  currency: string;
  expires_at: Date;
};

export type DailyCheckinCouponIssueResult =
  | { status: 'issued'; replayed: boolean; coupon: DailyCheckinCouponSummary }
  | { status: 'already_holding'; coupon: DailyCheckinCouponSummary }
  | { status: 'lane_unsupported' };

export type DailyCheckinCouponStatus = 'active' | 'redeemed' | 'expired';

/** What the member's Daily Rewards card may show about their coupon. */
export type DailyCheckinMemberCoupon =
  | { status: 'none' }
  | { status: 'active'; coupon: DailyCheckinCouponSummary }
  | {
      status: Exclude<DailyCheckinCouponStatus, 'active'>;
      currency: string;
      expires_at: Date;
    };

/**
 * A concurrent issue for the same cycle (or, at 2^-50 odds, a code collision)
 * won the unique index. Retryable: the claim retries with the same
 * Idempotency-Key and the retry replays the committed coupon.
 */
export class DailyCheckinCouponConflictError extends Error {
  readonly retryable = true;

  constructor(message = 'Daily Rewards coupon issuance conflicted.') {
    super(message);
    this.name = 'DailyCheckinCouponConflictError';
  }
}

type CouponRow = {
  _id: unknown;
  code: string;
  currency: string;
  end_at: Date;
  disabled?: boolean;
  start_at?: Date;
  quantity?: number;
  quantity_used?: number;
  assigned_user_id?: unknown;
};

export function dailyCheckinCouponSourceKey(
  userId: string,
  cycleId: string,
): string {
  return `${DAILY_CHECKIN_COUPON_SOURCE}:${userId}:${cycleId}`;
}

/**
 * The replay lookup by `source_key`, shaped so
 * `uniq_withdraw_fee_coupon_source_key` can serve it. That index is partial on
 * `{ source_key: { $type: 'string' } }`, and the planner only uses a partial
 * index when the query implies its filter: a bare equality does not imply
 * `$type` and is a COLLSCAN of every withdraw fee coupon (MongoDB 8 explain),
 * inside the Day-7 claim transaction. The repeated `$type` makes it an IXSCAN
 * without changing what matches.
 */
export function dailyCheckinCouponSourceKeyFilter(sourceKey: string) {
  return { source_key: { $eq: sourceKey, $type: 'string' as const } };
}

/** 23:59:59.999 Asia/Bangkok on the day `days` after `now`'s Bangkok day. */
function bangkokEndOfDayAfter(now: Date, days: number): Date {
  const [year, month, day] = bangkokDayKey(now).split('-').map(Number);
  const nextMidnightBangkokAsUtc = Date.UTC(year, month - 1, day + days + 1);
  return new Date(nextMidnightBangkokAsUtc - BANGKOK_UTC_OFFSET_MS - 1);
}

function assertValidDate(value: Date, label: string): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new RangeError(`${label} must be a valid date`);
  }
}

/** `end_at` for a coupon issued at `issuedAt`: Bangkok end of day of issue + TTL. */
export function dailyCheckinCouponEndAt(issuedAt: Date, ttlDays: number): Date {
  assertValidDate(issuedAt, 'issuedAt');
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > MAX_TTL_DAYS) {
    throw new RangeError(
      `ttlDays must be an integer between 1 and ${MAX_TTL_DAYS}`,
    );
  }
  return bangkokEndOfDayAfter(issuedAt, ttlDays);
}

/** A fresh code from the CSPRNG. `nextIndex` exists for deterministic tests. */
export function generateDailyCheckinCouponCode(
  nextIndex: (bound: number) => number = (bound) => randomInt(bound),
): string {
  let suffix = '';
  for (let i = 0; i < CODE_RANDOM_LENGTH; i += 1) {
    suffix += CROCKFORD_ALPHABET[nextIndex(CROCKFORD_ALPHABET.length)];
  }
  return `${CODE_PREFIX}${suffix}`;
}

/** Whether a (normalised) code has the system-issued Daily Rewards shape. */
export function isDailyCheckinCouponCode(
  code: string | null | undefined,
): boolean {
  return typeof code === 'string' && CODE_PATTERN.test(code);
}

/**
 * The coupon code an admin activity row may carry. A system-issued Daily
 * Rewards code is a bearer secret, so it is left out and the row identifies
 * the coupon by id; an admin-authored code is returned unchanged. A code with
 * the system shape is treated as system-issued even when the source is not
 * known, which can only ever hide more.
 */
export function auditableCouponCode(
  code: string | null | undefined,
  source?: string | null,
): string | undefined {
  if (
    source === DAILY_CHECKIN_COUPON_SOURCE ||
    isDailyCheckinCouponCode(code)
  ) {
    return undefined;
  }
  return code ?? undefined;
}

/** The member's usable Daily Rewards coupon(s): D6 allows at most one. */
export function activeDailyCheckinCouponFilter(
  userId: Types.ObjectId,
  now: Date,
) {
  return {
    assigned_user_id: userId,
    source: DAILY_CHECKIN_COUPON_SOURCE,
    disabled: { $ne: true },
    start_at: { $lte: now },
    // applyWithdrawFeeCouponDiscount expires a coupon only when now > end_at.
    end_at: { $gte: now },
    $expr: { $lt: ['$quantity_used', { $ifNull: ['$quantity', 0] }] },
  };
}

/**
 * Card status of an issued coupon. A coupon an operator disabled reads as
 * `expired`: it can no longer be used, and the contract has no revoked state.
 */
export function deriveDailyCheckinCouponStatus(
  coupon: Pick<CouponRow, 'disabled' | 'end_at' | 'quantity' | 'quantity_used'>,
  now: Date,
): DailyCheckinCouponStatus {
  if (
    typeof coupon.quantity !== 'number' ||
    (coupon.quantity_used ?? 0) >= coupon.quantity
  ) {
    return 'redeemed';
  }
  if (coupon.disabled || now > coupon.end_at) {
    return 'expired';
  }
  return 'active';
}

/**
 * D6: the extra write an admin reject makes after restoring a Daily Rewards
 * coupon's inventory. The coupon keeps its expiry unless less than seven
 * Bangkok days remain, in which case it moves to the Bangkok end of day seven
 * days after the restore. Returns null for admin-authored coupons, whose
 * restore stays exactly as it was. The `source` filter keeps the write inert
 * even if an admin-authored code happened to share the system shape.
 */
export function dailyCheckinCouponRestoreExtension(input: {
  couponId: Types.ObjectId;
  codeSnapshot: string | null | undefined;
  restoredAt: Date;
}) {
  if (!isDailyCheckinCouponCode(input.codeSnapshot)) {
    return null;
  }
  const floor = bangkokEndOfDayAfter(input.restoredAt, RESTORE_MIN_DAYS);
  return {
    filter: {
      _id: input.couponId,
      source: DAILY_CHECKIN_COUPON_SOURCE,
      end_at: { $lt: floor },
    },
    update: { $set: { end_at: floor } },
  };
}

function summary(row: CouponRow): DailyCheckinCouponSummary {
  return {
    id: String(row._id),
    code: row.code,
    currency: row.currency,
    expires_at: row.end_at,
  };
}

function requireMemberObjectId(userId: string): Types.ObjectId {
  if (typeof userId !== 'string' || !Types.ObjectId.isValid(userId)) {
    throw new RangeError('userId must be a member ObjectId');
  }
  const objectId = new Types.ObjectId(userId);
  // isValid also accepts any 12-byte string; require the canonical hex form.
  if (objectId.toHexString() !== userId.toLowerCase()) {
    throw new RangeError('userId must be a member ObjectId');
  }
  return objectId;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

@Injectable()
export class DailyCheckinCouponIssuer {
  constructor(
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * Issue the coupon for one completed cycle inside the caller's claim
   * transaction. Idempotent on `source_key`: a replay returns the coupon the
   * cycle already minted. Refuses with `already_holding` while the member
   * holds an active coupon from an earlier cycle (D6: at most one unused).
   */
  async issue(input: {
    userId: string;
    cycleId: string;
    /** The member's withdraw lane currency. */
    currency: string;
    ttlDays: number;
    now: Date;
    session: ClientSession;
  }): Promise<DailyCheckinCouponIssueResult> {
    const { session, now } = input;
    const currency = String(input.currency ?? '')
      .trim()
      .toUpperCase();
    if (!SUPPORTED_CURRENCIES.includes(currency)) {
      return { status: 'lane_unsupported' };
    }
    const userObjectId = requireMemberObjectId(input.userId);
    const userId = userObjectId.toHexString();
    if (
      typeof input.cycleId !== 'string' ||
      !CYCLE_ID_PATTERN.test(input.cycleId)
    ) {
      throw new RangeError('cycleId must be 1-64 characters of [A-Za-z0-9_-]');
    }
    const endAt = dailyCheckinCouponEndAt(now, input.ttlDays);
    const sourceKey = dailyCheckinCouponSourceKey(userId, input.cycleId);

    const minted = (await this.couponModel
      .findOne(dailyCheckinCouponSourceKeyFilter(sourceKey))
      .session(session)
      .exec()) as CouponRow | null;
    if (minted) {
      if (String(minted.assigned_user_id) !== userId) {
        // Unreachable while the key embeds the member id; refuse loudly
        // rather than hand one member another member's bearer code.
        throw new DailyCheckinCouponConflictError(
          'Daily Rewards coupon source_key is bound to a different member.',
        );
      }
      return { status: 'issued', replayed: true, coupon: summary(minted) };
    }

    const holding = (await this.couponModel
      .findOne(activeDailyCheckinCouponFilter(userObjectId, now))
      .session(session)
      .exec()) as CouponRow | null;
    if (holding) {
      return { status: 'already_holding', coupon: summary(holding) };
    }

    let created: CouponRow;
    try {
      const [doc] = (await this.couponModel.create(
        [
          {
            code: generateDailyCheckinCouponCode(),
            name: COUPON_NAME,
            discount_mode: 'waive',
            discount_value: 0,
            currency,
            start_at: now,
            end_at: endAt,
            disabled: false,
            quantity: 1,
            quantity_used: 0,
            unlimited_quantity: false,
            usage_per_user: 1,
            applies_to: ['bank_transfer'],
            assigned_user_id: userObjectId,
            source: DAILY_CHECKIN_COUPON_SOURCE,
            source_key: sourceKey,
          },
        ],
        { session },
      )) as unknown as CouponRow[];
      created = doc;
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        throw new DailyCheckinCouponConflictError();
      }
      throw error;
    }

    await this.adminActivity.appendRequired(
      {
        actor_type: 'system',
        actor_label: 'daily_checkin',
        action: 'withdraw.fee_coupon.issued',
        entity_type: 'withdraw_fee_coupon',
        entity_id: String(created._id),
        summary: 'Issued a Daily Rewards free-withdrawal coupon',
        metadata: {
          source: DAILY_CHECKIN_COUPON_SOURCE,
          user_id: userId,
          cycle_id: input.cycleId,
          currency,
          discount_mode: 'waive',
          end_at: endAt.toISOString(),
        },
      },
      session,
    );

    return { status: 'issued', replayed: false, coupon: summary(created) };
  }

  /**
   * The member's Daily Rewards coupon for the card: the active one (with its
   * code, for the owner only), else the most recent one's terminal status
   * without its code, else `none`.
   */
  async describeForMember(
    userId: string,
    now: Date,
    session?: ClientSession,
  ): Promise<DailyCheckinMemberCoupon> {
    const userObjectId = requireMemberObjectId(userId);
    assertValidDate(now, 'now');

    const activeQuery = this.couponModel
      .findOne(activeDailyCheckinCouponFilter(userObjectId, now))
      .sort({ end_at: 1 });
    if (session) activeQuery.session(session);
    const active = (await activeQuery.exec()) as CouponRow | null;
    if (active) {
      return { status: 'active', coupon: summary(active) };
    }

    const latestQuery = this.couponModel
      .findOne({
        assigned_user_id: userObjectId,
        source: DAILY_CHECKIN_COUPON_SOURCE,
      })
      .sort({ createdAt: -1 });
    if (session) latestQuery.session(session);
    const latest = (await latestQuery.exec()) as CouponRow | null;
    if (!latest) {
      return { status: 'none' };
    }
    const status = deriveDailyCheckinCouponStatus(latest, now);
    if (status === 'active') {
      // Raced into validity between the two reads (e.g. an admin restore);
      // report what the active read would have.
      return { status: 'active', coupon: summary(latest) };
    }
    return { status, currency: latest.currency, expires_at: latest.end_at };
  }
}
