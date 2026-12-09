import { Types } from 'mongoose';

import { PointService } from './point.service';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

/**
 * The wiring test for `GET /point/referral-list`.
 *
 * `referral-invite-summary.spec.ts` proves the RULES. This proves the rules
 * actually reach the response, which is the half that has broken before: a
 * field can exist on a type, be written on some other path, and never be sent
 * to the app — and the client then papers over the gap with a constant, which
 * is exactly how the "Shopped with Us" tab came to be empty for every member.
 */

/** A legacy payout's mint date, before the partner-paid cut-over (L1). */
const MINTED_BEFORE_CUTOVER = new Date('2026-09-01T00:00:00.000Z');
const REFERRER = new Types.ObjectId('507f1f77bcf86cd799439011');
const SHOPPER = new Types.ObjectId('507f1f77bcf86cd799439012');
const JOINER = new Types.ObjectId('507f1f77bcf86cd799439013');

function makeService(opts: {
  invited: { _id: Types.ObjectId; username: string }[];
  approvedPurchaserIds?: Types.ObjectId[];
  payouts?: {
    referee_id: Types.ObjectId;
    bonus_amount: number;
    idempotency_key?: string;
    createdAt?: Date;
  }[];
  /** The bonus conversion rows that share a payout's key (#3484 S2b). */
  bonusRows?: Record<string, unknown>[];
  currency?: string;
  captureDistinctFilter?: (filter: unknown) => void;
}) {
  const userModel = {
    findOne: jest.fn().mockResolvedValue({ _id: REFERRER }),
    find: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(opts.invited),
    }),
  };
  // No legacy credited rows: signing up has paid nothing since #2352, so a
  // member onboarded today has only the synthetic "joined" half.
  const pointModel = {
    find: jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    }),
  };
  const conversionModel = {
    distinct: jest
      .fn()
      .mockImplementation((_field: string, filter: unknown) => {
        opts.captureDistinctFilter?.(filter);
        return Promise.resolve(opts.approvedPurchaserIds ?? []);
      }),
    findOne: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue(
            opts.currency ? { currency: opts.currency } : null,
          ),
      }),
    }),
    // Reads only the projected fields, as MongoDB does, so a dropped projection
    // shows here (18B slice 3b).
    find: jest
      .fn()
      .mockImplementation((_filter: unknown, projection: unknown) => {
        const fields = String(projection ?? '')
          .split(/\s+/)
          .filter(Boolean);
        return {
          lean: jest
            .fn()
            .mockResolvedValue(
              (opts.bonusRows ?? []).map((row) =>
                fields.length === 0
                  ? row
                  : Object.fromEntries(
                      Object.entries(row).filter(([key]) =>
                        fields.includes(key),
                      ),
                    ),
              ),
            ),
        };
      }),
  };
  const referralPayoutModel = {
    find: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(opts.payouts ?? []),
    }),
  };

  return new PointService(
    userModel as never,
    pointModel as never,
    conversionModel as never,
    {} as never,
    { capture: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
    new MongoPointLedgerReadAdapter(
      userModel as never,
      pointModel as never,
      conversionModel as never,
      referralPayoutModel as never,
      {} as never,
    ),
  );
}

const rowFor = (rows: unknown[], id: Types.ObjectId) =>
  (rows as Record<string, any>[]).find(
    (row) => String(row.referral_id?._id) === String(id),
  ) as Record<string, any>;

describe('getListReferral > given a friend who has shopped > then the row says so', () => {
  it('marks the friend with an approved purchase, and not the one without', async () => {
    const service = makeService({
      invited: [
        { _id: SHOPPER, username: 'ShopBuddy' },
        { _id: JOINER, username: 'JustJoined' },
      ],
      approvedPurchaserIds: [SHOPPER],
    });

    const rows = await service.getListReferral(REFERRER.toHexString());

    expect(rowFor(rows, SHOPPER).has_shopped).toBe(true);
    expect(rowFor(rows, JOINER).has_shopped).toBe(false);
  });

  it('carries the purchase count and the money the inviter earned', async () => {
    const service = makeService({
      invited: [{ _id: SHOPPER, username: 'ShopBuddy' }],
      approvedPurchaserIds: [SHOPPER],
      payouts: [
        {
          referee_id: SHOPPER,
          bonus_amount: 10,
          createdAt: MINTED_BEFORE_CUTOVER,
        },
        {
          referee_id: SHOPPER,
          bonus_amount: 25.5,
          createdAt: MINTED_BEFORE_CUTOVER,
        },
        {
          referee_id: SHOPPER,
          bonus_amount: 4.5,
          createdAt: MINTED_BEFORE_CUTOVER,
        },
      ],
      currency: 'THB',
    });

    const row = rowFor(
      await service.getListReferral(REFERRER.toHexString()),
      SHOPPER,
    );

    expect(row.bonus_conversion_count).toBe(3);
    expect(row.bonus_earned).toBe(40);
    expect(row.bonus_currency).toBe('THB');
  });

  it('reports zero rather than nothing for a friend who has only joined', async () => {
    const service = makeService({
      invited: [{ _id: JOINER, username: 'JustJoined' }],
    });

    const row = rowFor(
      await service.getListReferral(REFERRER.toHexString()),
      JOINER,
    );

    expect(row.has_shopped).toBe(false);
    expect(row.bonus_conversion_count).toBe(0);
    expect(row.bonus_earned).toBe(0);
  });
});

/*
 * #3484 S2b: the list reads the bonus row behind each payout. A paid bonus is the
 * money the inviter earned; one still waiting for the partner is shown as pending.
 */
describe('getListReferral > a bonus still waiting for the partner > then it is pending, not earned', () => {
  const PAID_KEY = 'referral:bonus:v1:source:legacy:purchase:conversion:paid';
  const PENDING_KEY =
    'referral:bonus:v1:source:legacy:purchase:conversion:pending';

  it('reports the waiting bonus as bonus_pending and keeps it out of bonus_earned', async () => {
    const service = makeService({
      invited: [{ _id: SHOPPER, username: 'ShopBuddy' }],
      approvedPurchaserIds: [SHOPPER],
      payouts: [
        {
          referee_id: SHOPPER,
          bonus_amount: 10,
          idempotency_key: PAID_KEY,
        },
        {
          referee_id: SHOPPER,
          bonus_amount: 25.5,
          idempotency_key: PENDING_KEY,
        },
      ],
      bonusRows: [
        {
          referral_bonus_payout_key: PAID_KEY,
          conversion_status: 'approved',
          referral_bonus_settled_at: new Date('2026-10-30T02:00:00.000Z'),
        },
        {
          referral_bonus_payout_key: PENDING_KEY,
          conversion_status: 'pending',
        },
      ],
      currency: 'THB',
    });

    const row = rowFor(
      await service.getListReferral(REFERRER.toHexString()),
      SHOPPER,
    );

    expect(row.bonus_earned).toBe(10);
    expect(row.bonus_pending).toBe(25.5);
    // #3484 S2b: a dot is a slot, so the waiting purchase draws one beside the paid one.
    expect(row.bonus_conversion_count).toBe(2);
    expect(row.bonus_pending_count).toBe(1);
  });
});

describe('getListReferral > the purchase query > then payouts are excluded from it', () => {
  it("does not count a friend's own referral bonus as shopping", async () => {
    /*
     * A friend's referral bonus and quest prize are real approved conversions on
     * their account. Without this exclusion a friend who has never bought
     * anything — but was themselves paid a bonus — lands in "Shopped with Us",
     * which is the original bug with the sign flipped.
     */
    let filter: Record<string, any> | undefined;
    const service = makeService({
      invited: [{ _id: SHOPPER, username: 'ShopBuddy' }],
      captureDistinctFilter: (f) => {
        filter = f as Record<string, any>;
      },
    });

    await service.getListReferral(REFERRER.toHexString());

    expect(filter?.offer_name?.$nin).toContain(REFERRAL_BONUS_OFFER_NAME);
    expect(filter?.quest_synthetic_reward).toEqual({ $ne: true });
  });

  it('asks only about the friends this member actually invited', async () => {
    let filter: Record<string, any> | undefined;
    const service = makeService({
      invited: [{ _id: SHOPPER, username: 'ShopBuddy' }],
      captureDistinctFilter: (f) => {
        filter = f as Record<string, any>;
      },
    });

    await service.getListReferral(REFERRER.toHexString());

    expect(filter?.user_id?.$in).toHaveLength(1);
    expect(String(filter?.user_id?.$in?.[0])).toBe(SHOPPER.toHexString());
  });

  it('skips both queries entirely when nobody has been invited', async () => {
    const service = makeService({ invited: [] });

    const rows = await service.getListReferral(REFERRER.toHexString());

    expect(rows).toEqual([]);
  });
});

describe('getListReferral > a taken-back bonus (18B slice 3b, #4812) > then it stays earned, and only a final one frees its dot', () => {
  const key = (n: number) =>
    `referral:bonus:v1:source:legacy:purchase:conversion:${n}`;

  it('keeps all three in bonus_earned, frees the final dot, and counts both take-backs', async () => {
    const service = makeService({
      invited: [{ _id: SHOPPER, username: 'ShopBuddy' }],
      approvedPurchaserIds: [SHOPPER],
      payouts: [1, 2, 3].map((n) => ({
        referee_id: SHOPPER,
        bonus_amount: n * 10,
        idempotency_key: key(n),
      })),
      bonusRows: [
        {
          referral_bonus_payout_key: key(1),
          conversion_status: 'approved',
        },
        {
          referral_bonus_payout_key: key(2),
          conversion_status: 'approved',
          referral_bonus_reversal_open_at: new Date('2026-11-03T17:00:05.000Z'),
        },
        {
          referral_bonus_payout_key: key(3),
          conversion_status: 'approved',
          referral_bonus_reversal_open_at: new Date('2026-11-03T17:00:05.000Z'),
          referral_bonus_reversal_final_at: new Date(
            '2026-11-03T17:00:05.000Z',
          ),
        },
      ],
      currency: 'THB',
    });

    const row = rowFor(
      await service.getListReferral(REFERRER.toHexString()),
      SHOPPER,
    );

    expect(row.bonus_earned).toBe(60);
    expect(row.bonus_conversion_count).toBe(2);
    expect(row.bonus_taken_back_count).toBe(2);
  });
});
