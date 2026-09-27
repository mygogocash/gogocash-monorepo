import { Types, type ClientSession } from 'mongoose';
import {
  DAILY_CHECKIN_COUPON_SOURCE,
  DailyCheckinCouponConflictError,
  DailyCheckinCouponIssuer,
  activeDailyCheckinCouponFilter,
  auditableCouponCode,
  dailyCheckinCouponEndAt,
  dailyCheckinCouponRestoreExtension,
  dailyCheckinCouponSourceKey,
  deriveDailyCheckinCouponStatus,
  generateDailyCheckinCouponCode,
  isDailyCheckinCouponCode,
} from './daily-checkin-coupon-issuer';
import { applyWithdrawFeeCouponDiscount } from './resolve-withdraw-fee';

type StoredCoupon = Record<string, unknown> & {
  _id: Types.ObjectId;
  code: string;
  currency: string;
  end_at: Date;
  source_key?: string;
};

const USER_ID = new Types.ObjectId().toHexString();
const OTHER_USER_ID = new Types.ObjectId().toHexString();
const session = { id: 'session-1' } as unknown as ClientSession;

/** A chainable query stub resolving to `value`, mirroring mongoose's API. */
function query<T>(value: T) {
  const chain: Record<string, jest.Mock> = {};
  chain.session = jest.fn().mockReturnValue(chain);
  chain.sort = jest.fn().mockReturnValue(chain);
  chain.lean = jest.fn().mockReturnValue(chain);
  chain.exec = jest.fn().mockResolvedValue(value);
  return chain;
}

function storedCoupon(overrides: Partial<StoredCoupon> = {}): StoredCoupon {
  return {
    _id: new Types.ObjectId(),
    code: 'FREEWD0123456789',
    currency: 'THB',
    disabled: false,
    start_at: new Date('2026-09-01T00:00:00.000Z'),
    end_at: new Date('2026-10-27T16:59:59.999Z'),
    quantity: 1,
    quantity_used: 0,
    unlimited_quantity: false,
    usage_per_user: 1,
    assigned_user_id: new Types.ObjectId(USER_ID),
    source: DAILY_CHECKIN_COUPON_SOURCE,
    source_key: dailyCheckinCouponSourceKey(USER_ID, 'cycle-1'),
    ...overrides,
  };
}

function buildIssuer(model: Record<string, jest.Mock>) {
  const adminActivity = {
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const issuer = new DailyCheckinCouponIssuer(
    model as never,
    adminActivity as never,
  );
  return { issuer, adminActivity };
}

describe('daily-checkin coupon code', () => {
  it('generates FREEWD plus ten Crockford base32 characters (50 random bits), alphanumeric only', () => {
    const code = generateDailyCheckinCouponCode();
    expect(code).toMatch(/^FREEWD[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/);
    // The customer DTOs accept `^[A-Za-z0-9]+$` only; a hyphenated code would
    // be refused by the ValidationPipe before it ever reached the service.
    expect(code).toMatch(/^[A-Za-z0-9]+$/);
    expect(isDailyCheckinCouponCode(code)).toBe(true);
  });

  it('draws every character from the injected CSPRNG index source', () => {
    const indices = [0, 31, 1, 30, 10, 17, 18, 20, 21, 27];
    let call = 0;
    const code = generateDailyCheckinCouponCode((bound) => {
      expect(bound).toBe(32);
      return indices[call++];
    });
    expect(code).toBe('FREEWD0Z1YAHJMNV');
  });

  it('does not classify admin-authored codes as system-issued', () => {
    expect(isDailyCheckinCouponCode('FREEWD12')).toBe(false);
    expect(isDailyCheckinCouponCode('SAVEFEE')).toBe(false);
    // Crockford base32 excludes I, L, O and U.
    expect(isDailyCheckinCouponCode('FREEWDILOU012345')).toBe(false);
    expect(isDailyCheckinCouponCode(undefined)).toBe(false);
  });
});

describe('dailyCheckinCouponEndAt (Asia/Bangkok end of day of issue + TTL)', () => {
  it('ends at 23:59:59.999 Bangkok on the issue day plus the TTL', () => {
    // 2026-09-27 10:00 Bangkok.
    expect(
      dailyCheckinCouponEndAt(new Date('2026-09-27T03:00:00.000Z'), 30),
    ).toEqual(new Date('2026-10-27T16:59:59.999Z'));
  });

  it('treats 16:59:59Z and 17:00:00Z as different Bangkok issue days', () => {
    expect(
      dailyCheckinCouponEndAt(new Date('2026-09-27T16:59:59.000Z'), 30),
    ).toEqual(new Date('2026-10-27T16:59:59.999Z'));
    expect(
      dailyCheckinCouponEndAt(new Date('2026-09-27T17:00:00.000Z'), 30),
    ).toEqual(new Date('2026-10-28T16:59:59.999Z'));
  });

  it('rolls over month and year boundaries', () => {
    expect(
      dailyCheckinCouponEndAt(new Date('2026-12-15T00:00:00.000Z'), 30),
    ).toEqual(new Date('2027-01-14T16:59:59.999Z'));
    expect(
      dailyCheckinCouponEndAt(new Date('2028-02-28T12:00:00.000Z'), 1),
    ).toEqual(new Date('2028-02-29T16:59:59.999Z'));
  });

  it.each([0, -1, 1.5, Number.NaN, 366])('refuses a TTL of %s days', (ttl) => {
    expect(() =>
      dailyCheckinCouponEndAt(new Date('2026-09-27T03:00:00.000Z'), ttl),
    ).toThrow(RangeError);
  });
});

describe('deriveDailyCheckinCouponStatus', () => {
  const now = new Date('2026-10-01T00:00:00.000Z');

  it('is active while unused, enabled and inside its window', () => {
    expect(deriveDailyCheckinCouponStatus(storedCoupon(), now)).toBe('active');
  });

  it('is redeemed once its single use is consumed', () => {
    expect(
      deriveDailyCheckinCouponStatus(storedCoupon({ quantity_used: 1 }), now),
    ).toBe('redeemed');
  });

  it('is expired after end_at, and when an operator disabled it', () => {
    expect(
      deriveDailyCheckinCouponStatus(
        storedCoupon({ end_at: new Date('2026-09-30T23:59:59.999Z') }),
        now,
      ),
    ).toBe('expired');
    expect(
      deriveDailyCheckinCouponStatus(storedCoupon({ disabled: true }), now),
    ).toBe('expired');
  });
});

describe('activeDailyCheckinCouponFilter', () => {
  it('matches only the member’s own enabled, unexpired, unused system coupon', () => {
    const now = new Date('2026-10-01T00:00:00.000Z');
    expect(
      activeDailyCheckinCouponFilter(new Types.ObjectId(USER_ID), now),
    ).toEqual({
      assigned_user_id: new Types.ObjectId(USER_ID),
      source: DAILY_CHECKIN_COUPON_SOURCE,
      disabled: { $ne: true },
      start_at: { $lte: now },
      end_at: { $gte: now },
      $expr: { $lt: ['$quantity_used', { $ifNull: ['$quantity', 0] }] },
    });
  });
});

describe('auditableCouponCode (activity-trail redaction)', () => {
  it('leaves a system-issued code out, by source or by shape', () => {
    expect(
      auditableCouponCode('FREEWD0123456789', DAILY_CHECKIN_COUPON_SOURCE),
    ).toBeUndefined();
    expect(auditableCouponCode('FREEWD0123456789')).toBeUndefined();
    expect(
      auditableCouponCode('ANYCODE', DAILY_CHECKIN_COUPON_SOURCE),
    ).toBeUndefined();
  });

  it('keeps an admin-authored code unchanged', () => {
    expect(auditableCouponCode('SAVE10')).toBe('SAVE10');
    expect(auditableCouponCode('FREEWD12', 'admin')).toBe('FREEWD12');
    expect(auditableCouponCode(null)).toBeUndefined();
    expect(auditableCouponCode(undefined)).toBeUndefined();
  });
});

describe('dailyCheckinCouponRestoreExtension (D6)', () => {
  const couponId = new Types.ObjectId();

  it('extends a restored system coupon to the Bangkok end of day seven days after the restore when less remains', () => {
    // 2026-10-01 10:00 Bangkok.
    const restoredAt = new Date('2026-10-01T03:00:00.000Z');
    const floor = new Date('2026-10-08T16:59:59.999Z');
    expect(
      dailyCheckinCouponRestoreExtension({
        couponId,
        codeSnapshot: 'FREEWD0123456789',
        restoredAt,
      }),
    ).toEqual({
      filter: {
        _id: couponId,
        source: DAILY_CHECKIN_COUPON_SOURCE,
        end_at: { $lt: floor },
      },
      update: { $set: { end_at: floor } },
    });
  });

  it('leaves admin-authored coupons untouched', () => {
    expect(
      dailyCheckinCouponRestoreExtension({
        couponId,
        codeSnapshot: 'SAVEFEE',
        restoredAt: new Date('2026-10-01T03:00:00.000Z'),
      }),
    ).toBeNull();
    expect(
      dailyCheckinCouponRestoreExtension({
        couponId,
        codeSnapshot: null,
        restoredAt: new Date('2026-10-01T03:00:00.000Z'),
      }),
    ).toBeNull();
  });
});

describe('DailyCheckinCouponIssuer.issue', () => {
  const now = new Date('2026-09-27T03:00:00.000Z');
  const baseInput = {
    userId: USER_ID,
    cycleId: 'cycle-1',
    currency: 'THB',
    ttlDays: 30,
    now,
    session,
  };

  it('creates one bound waive coupon inside the caller’s session and audits it without the code', async () => {
    const model = {
      findOne: jest.fn().mockReturnValue(query(null)),
      create: jest.fn(async (docs: StoredCoupon[]) =>
        docs.map((doc) => ({ ...doc, _id: new Types.ObjectId() })),
      ),
    };
    const { issuer, adminActivity } = buildIssuer(model);

    const result = await issuer.issue(baseInput);

    expect(model.create).toHaveBeenCalledTimes(1);
    const [docs, options] = model.create.mock.calls[0] as unknown as [
      StoredCoupon[],
      { session: ClientSession },
    ];
    expect(options).toEqual({ session });
    expect(docs).toHaveLength(1);
    const [doc] = docs;
    expect(doc).toEqual({
      code: expect.stringMatching(/^FREEWD[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/),
      name: 'Free withdrawal (Daily Rewards)',
      discount_mode: 'waive',
      discount_value: 0,
      currency: 'THB',
      start_at: now,
      end_at: new Date('2026-10-27T16:59:59.999Z'),
      disabled: false,
      quantity: 1,
      quantity_used: 0,
      unlimited_quantity: false,
      usage_per_user: 1,
      applies_to: ['bank_transfer'],
      assigned_user_id: new Types.ObjectId(USER_ID),
      source: 'daily_checkin',
      source_key: `daily_checkin:${USER_ID}:cycle-1`,
    });
    expect(result).toEqual({
      status: 'issued',
      replayed: false,
      coupon: {
        id: expect.any(String),
        code: doc.code,
        currency: 'THB',
        expires_at: new Date('2026-10-27T16:59:59.999Z'),
      },
    });

    // Every read ran inside the claim transaction.
    for (const call of model.findOne.mock.results) {
      expect(call.value.session).toHaveBeenCalledWith(session);
    }
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    const [activity, activitySession] =
      adminActivity.appendRequired.mock.calls[0];
    expect(activitySession).toBe(session);
    expect(activity).toMatchObject({
      actor_type: 'system',
      action: 'withdraw.fee_coupon.issued',
      entity_type: 'withdraw_fee_coupon',
      metadata: expect.objectContaining({
        source: 'daily_checkin',
        user_id: USER_ID,
        cycle_id: 'cycle-1',
        currency: 'THB',
      }),
    });
    // The code is a bearer secret: it never enters the audit trail.
    expect(JSON.stringify(activity)).not.toContain(doc.code);
  });

  it('the issued coupon waives the fee for its owner only', async () => {
    const model = {
      findOne: jest.fn().mockReturnValue(query(null)),
      create: jest.fn(async (docs: StoredCoupon[]) =>
        docs.map((doc) => ({ ...doc, _id: new Types.ObjectId() })),
      ),
    };
    const { issuer } = buildIssuer(model);
    await issuer.issue(baseInput);
    const [[doc]] = model.create.mock.calls[0] as unknown as [StoredCoupon[]];
    const like = {
      ...(doc as unknown as Parameters<
        typeof applyWithdrawFeeCouponDiscount
      >[0]['coupon']),
      _id: 'c1',
      assigned_user_id: USER_ID,
    };
    const redeemAt = new Date('2026-10-01T00:00:00.000Z');

    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 30,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: like,
        userRedemptionCount: 0,
        userId: USER_ID,
        now: redeemAt,
      }),
    ).toMatchObject({ ok: true, discount: 30, finalFee: 0 });
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 30,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: like,
        userRedemptionCount: 0,
        userId: OTHER_USER_ID,
        now: redeemAt,
      }),
    ).toEqual({ ok: false, reason: 'coupon_not_owned' });
  });

  it('replays the coupon already issued for this cycle instead of issuing a second one', async () => {
    const existing = storedCoupon();
    const model = {
      findOne: jest.fn().mockReturnValue(query(existing)),
      create: jest.fn(),
    };
    const { issuer, adminActivity } = buildIssuer(model);

    await expect(issuer.issue(baseInput)).resolves.toEqual({
      status: 'issued',
      replayed: true,
      coupon: {
        id: String(existing._id),
        code: existing.code,
        currency: 'THB',
        expires_at: existing.end_at,
      },
    });
    // `$type` repeats the partial index filter so the planner can use
    // uniq_withdraw_fee_coupon_source_key (a bare equality is a COLLSCAN).
    expect(model.findOne).toHaveBeenCalledWith({
      source_key: { $eq: `daily_checkin:${USER_ID}:cycle-1`, $type: 'string' },
    });
    expect(model.create).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('refuses with already_holding while the member holds an active coupon from an earlier cycle', async () => {
    const holding = storedCoupon({
      source_key: dailyCheckinCouponSourceKey(USER_ID, 'cycle-0'),
    });
    const model = {
      findOne: jest
        .fn()
        .mockReturnValueOnce(query(null))
        .mockReturnValueOnce(query(holding)),
      create: jest.fn(),
    };
    const { issuer, adminActivity } = buildIssuer(model);

    await expect(issuer.issue(baseInput)).resolves.toEqual({
      status: 'already_holding',
      coupon: {
        id: String(holding._id),
        code: holding.code,
        currency: 'THB',
        expires_at: holding.end_at,
      },
    });
    expect(model.findOne).toHaveBeenNthCalledWith(
      2,
      activeDailyCheckinCouponFilter(new Types.ObjectId(USER_ID), now),
    );
    expect(model.create).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('refuses a non-THB lane with lane_unsupported and touches nothing (D6: THB bank transfer only)', async () => {
    const model = { findOne: jest.fn(), create: jest.fn() };
    const { issuer } = buildIssuer(model);

    await expect(
      issuer.issue({ ...baseInput, currency: 'USD' }),
    ).resolves.toEqual({ status: 'lane_unsupported' });
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a malformed user id', { userId: 'not-an-object-id' }],
    ['an empty cycle id', { cycleId: '' }],
    ['a cycle id with separators', { cycleId: 'a:b' }],
    ['a zero TTL', { ttlDays: 0 }],
    ['a fractional TTL', { ttlDays: 1.5 }],
    ['an invalid clock', { now: new Date(Number.NaN) }],
  ])('refuses %s before touching the database', async (_label, patch) => {
    const model = { findOne: jest.fn(), create: jest.fn() };
    const { issuer } = buildIssuer(model);

    await expect(issuer.issue({ ...baseInput, ...patch })).rejects.toThrow();
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.create).not.toHaveBeenCalled();
  });

  it('refuses to replay a source_key row bound to another member', async () => {
    const model = {
      findOne: jest.fn().mockReturnValue(
        query(
          storedCoupon({
            assigned_user_id: new Types.ObjectId(OTHER_USER_ID),
          }),
        ),
      ),
      create: jest.fn(),
    };
    const { issuer } = buildIssuer(model);

    await expect(issuer.issue(baseInput)).rejects.toBeInstanceOf(
      DailyCheckinCouponConflictError,
    );
    expect(model.create).not.toHaveBeenCalled();
  });

  it('two concurrent issues for one cycle produce exactly one coupon; the loser surfaces a retryable conflict and its retry replays', async () => {
    // Fake collection enforcing the unique partial index on source_key.
    const rows: StoredCoupon[] = [];
    let releaseReads!: () => void;
    const bothRead = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    let reads = 0;
    const model = {
      findOne: jest.fn((filter: Record<string, unknown>) => {
        const wanted = (filter.source_key as { $eq?: unknown } | undefined)
          ?.$eq;
        const snapshot =
          'source_key' in filter
            ? (rows.find((row) => row.source_key === wanted) ?? null)
            : null;
        const chain = query(snapshot);
        // Both racers read before either writes: the check-then-insert race.
        chain.exec = jest.fn(async () => {
          if ('source_key' in filter) {
            reads += 1;
            if (reads === 2) releaseReads();
            await bothRead;
          }
          return snapshot;
        });
        return chain;
      }),
      create: jest.fn(async (docs: StoredCoupon[]) => {
        const [doc] = docs;
        if (rows.some((row) => row.source_key === doc.source_key)) {
          throw Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
          });
        }
        const stored = { ...doc, _id: new Types.ObjectId() };
        rows.push(stored);
        return [stored];
      }),
    };
    const { issuer, adminActivity } = buildIssuer(model);

    const results = await Promise.allSettled([
      issuer.issue(baseInput),
      issuer.issue(baseInput),
    ]);

    expect(rows).toHaveLength(1);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(DailyCheckinCouponConflictError);
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);

    // The claim transaction retries (same Idempotency-Key) → replay, no second row.
    reads = 2;
    releaseReads();
    await expect(issuer.issue(baseInput)).resolves.toMatchObject({
      status: 'issued',
      replayed: true,
      coupon: { id: String(rows[0]._id), code: rows[0].code },
    });
    expect(rows).toHaveLength(1);
  });

  it('propagates non-duplicate write failures unchanged', async () => {
    const failure = new Error('primary stepped down');
    const model = {
      findOne: jest.fn().mockReturnValue(query(null)),
      create: jest.fn().mockRejectedValue(failure),
    };
    const { issuer } = buildIssuer(model);

    await expect(issuer.issue(baseInput)).rejects.toBe(failure);
  });
});

describe('DailyCheckinCouponIssuer.describeForMember', () => {
  const now = new Date('2026-10-01T00:00:00.000Z');

  it('returns none when the member has never been issued a coupon', async () => {
    const model = {
      findOne: jest.fn().mockReturnValue(query(null)),
      create: jest.fn(),
    };
    const { issuer } = buildIssuer(model);

    await expect(issuer.describeForMember(USER_ID, now)).resolves.toEqual({
      status: 'none',
    });
  });

  it('returns the active coupon, with its code, to its owner', async () => {
    const active = storedCoupon();
    const model = {
      findOne: jest.fn().mockReturnValue(query(active)),
      create: jest.fn(),
    };
    const { issuer } = buildIssuer(model);

    await expect(issuer.describeForMember(USER_ID, now)).resolves.toEqual({
      status: 'active',
      coupon: {
        id: String(active._id),
        code: active.code,
        currency: 'THB',
        expires_at: active.end_at,
      },
    });
    expect(model.findOne).toHaveBeenCalledWith(
      activeDailyCheckinCouponFilter(new Types.ObjectId(USER_ID), now),
    );
  });

  it('describes the latest spent coupon without exposing its code', async () => {
    const spent = storedCoupon({ quantity_used: 1 });
    const model = {
      findOne: jest
        .fn()
        .mockReturnValueOnce(query(null))
        .mockReturnValueOnce(query(spent)),
      create: jest.fn(),
    };
    const { issuer } = buildIssuer(model);

    const described = await issuer.describeForMember(USER_ID, now);
    expect(described).toEqual({
      status: 'redeemed',
      currency: 'THB',
      expires_at: spent.end_at,
    });
    expect(JSON.stringify(described)).not.toContain(spent.code);
    expect(model.findOne).toHaveBeenNthCalledWith(2, {
      assigned_user_id: new Types.ObjectId(USER_ID),
      source: DAILY_CHECKIN_COUPON_SOURCE,
    });
  });

  it('refuses a malformed member id', async () => {
    const model = { findOne: jest.fn(), create: jest.fn() };
    const { issuer } = buildIssuer(model);

    await expect(issuer.describeForMember('nope', now)).rejects.toThrow();
    expect(model.findOne).not.toHaveBeenCalled();
  });
});
