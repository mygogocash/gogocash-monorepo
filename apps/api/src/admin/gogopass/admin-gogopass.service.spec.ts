import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GOGOPASS_INBOX_STUCK_AFTER_MS,
  ADMIN_GOGOPASS_QUERY_MAX_TIME_MS,
} from './admin-gogopass.contract';
import {
  AdminGoGoPassService,
  inboxFailureFilter,
  staleVerificationFilter,
  toInboxFailureRow,
  toLedgerRow,
  toMemberRow,
  toRedemptionRow,
} from './admin-gogopass.service';

const NOW = new Date('2026-09-27T05:00:00.000Z');
const HOUR = 60 * 60 * 1_000;

type Chain = {
  exec: jest.Mock;
  lean: jest.Mock;
  limit: jest.Mock;
  maxTimeMS: jest.Mock;
  populate: jest.Mock;
  select: jest.Mock;
  skip: jest.Mock;
  sort: jest.Mock;
};

function chain(result: unknown): Chain {
  const query = {} as Chain;
  for (const method of [
    'lean',
    'limit',
    'maxTimeMS',
    'populate',
    'select',
    'skip',
    'sort',
  ] as const) {
    query[method] = jest.fn().mockReturnValue(query);
  }
  query.exec = jest.fn().mockResolvedValue(result);
  return query;
}

function model(rows: unknown[] = [], total = rows.length) {
  const find = chain(rows);
  const count = chain(total);
  return {
    countDocuments: jest.fn().mockReturnValue(count),
    find: jest.fn().mockReturnValue(find),
    findQuery: find,
    countQuery: count,
  };
}

function build(
  overrides: Partial<{
    inbox: ReturnType<typeof model>;
    ledger: ReturnType<typeof model>;
    membership: ReturnType<typeof model>;
    redemption: ReturnType<typeof model>;
    user: ReturnType<typeof model>;
  }> = {},
) {
  const models = {
    inbox: overrides.inbox ?? model(),
    ledger: overrides.ledger ?? model(),
    membership: overrides.membership ?? model(),
    redemption: overrides.redemption ?? model(),
    user: overrides.user ?? model(),
  };
  const service = new AdminGoGoPassService(
    models.membership as never,
    models.user as never,
    models.ledger as never,
    models.inbox as never,
    models.redemption as never,
  );
  return { models, service };
}

const userId = new Types.ObjectId();
const membershipId = new Types.ObjectId();

function membershipDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: membershipId,
    user_id: { _id: userId, email: 'member@example.com', username: 'member' },
    status: 'active',
    source: 'revenuecat',
    provider_status: 'active',
    provider_store: 'app_store',
    provider_product_id: 'gogopass_monthly_thb_v2',
    provider_environment: 'production',
    provider_period_type: 'trial',
    provider_app_user_id: '9b2f5a8e-1c1d-4a4a-9a9a-1b2c3d4e5f60',
    provider_management_url: 'https://apps.apple.com/account/subscriptions',
    provider_snapshot_sha256: 'a'.repeat(64),
    will_renew: true,
    start_date: new Date('2026-09-01T00:00:00.000Z'),
    end_date: new Date('2026-10-01T00:00:00.000Z'),
    original_purchase_at: new Date('2026-09-01T00:00:00.000Z'),
    last_verified_at: new Date(NOW.getTime() - HOUR),
    ...overrides,
  };
}

describe('toMemberRow', () => {
  it('projects the console fields with ISO dates and no provider secrets', () => {
    const row = toMemberRow(membershipDoc(), NOW);

    expect(row).toEqual({
      membershipId: membershipId.toHexString(),
      userId: userId.toHexString(),
      email: 'member@example.com',
      username: 'member',
      status: 'active',
      providerStatus: 'active',
      store: 'app_store',
      productId: 'gogopass_monthly_thb_v2',
      environment: 'production',
      periodType: 'trial',
      willRenew: true,
      startDate: '2026-09-01T00:00:00.000Z',
      endDate: '2026-10-01T00:00:00.000Z',
      originalPurchaseAt: '2026-09-01T00:00:00.000Z',
      lastVerifiedAt: new Date(NOW.getTime() - HOUR).toISOString(),
      benefitsTerminatedAt: null,
      verificationStale: false,
    });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain('9b2f5a8e');
    expect(serialized).not.toContain('apps.apple.com');
    expect(serialized).not.toContain('a'.repeat(64));
  });

  it('flags an active membership not verified inside the 24h benefit window', () => {
    expect(
      toMemberRow(
        membershipDoc({
          last_verified_at: new Date(NOW.getTime() - 25 * HOUR),
        }),
        NOW,
      ).verificationStale,
    ).toBe(true);
    expect(
      toMemberRow(membershipDoc({ last_verified_at: undefined }), NOW)
        .verificationStale,
    ).toBe(true);
  });

  it('never flags an ended membership as stale', () => {
    expect(
      toMemberRow(
        membershipDoc({ status: 'expired', last_verified_at: undefined }),
        NOW,
      ).verificationStale,
    ).toBe(false);
  });

  it('survives a deleted user and an unknown period type', () => {
    const row = toMemberRow(
      membershipDoc({ user_id: null, provider_period_type: 'bogus' }),
      NOW,
    );
    expect(row.userId).toBeNull();
    expect(row.email).toBeNull();
    expect(row.periodType).toBeNull();
  });
});

describe('AdminGoGoPassService.listMembers', () => {
  it('reads only RevenueCat memberships, newest first, bounded and paged', async () => {
    const membership = model([membershipDoc()], 41);
    const { service } = build({ membership });

    const page = await service.listMembers({ page: 3, limit: 20 }, NOW);

    expect(membership.find).toHaveBeenCalledWith({ source: 'revenuecat' });
    expect(membership.findQuery.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(membership.findQuery.skip).toHaveBeenCalledWith(40);
    expect(membership.findQuery.limit).toHaveBeenCalledWith(20);
    expect(membership.findQuery.populate).toHaveBeenCalledWith(
      'user_id',
      'email username',
    );
    expect(membership.findQuery.maxTimeMS).toHaveBeenCalledWith(
      ADMIN_GOGOPASS_QUERY_MAX_TIME_MS,
    );
    expect(membership.countDocuments).toHaveBeenCalledWith({
      source: 'revenuecat',
    });
    expect(page).toMatchObject({
      page: 3,
      limit: 20,
      total: 41,
      totalPages: 3,
    });
    expect(page.data).toHaveLength(1);
    expect(page.data[0].membershipId).toBe(membershipId.toHexString());
  });

  it('clamps an oversized or nonsense page request', async () => {
    const membership = model([], 0);
    const { service } = build({ membership });

    const page = await service.listMembers({ page: -4, limit: 5000 }, NOW);

    expect(membership.findQuery.skip).toHaveBeenCalledWith(0);
    expect(membership.findQuery.limit).toHaveBeenCalledWith(100);
    expect(page).toMatchObject({
      page: 1,
      limit: 100,
      total: 0,
      totalPages: 0,
    });
  });

  it('filters by status and store', async () => {
    const membership = model();
    const { service } = build({ membership });

    await service.listMembers(
      { status: 'cancelled', store: 'play_store' },
      NOW,
    );

    expect(membership.find).toHaveBeenCalledWith({
      source: 'revenuecat',
      status: 'cancelled',
      provider_store: 'play_store',
    });
  });

  it.each([
    [{ status: 'pending' }],
    [{ store: 'App Store' }],
    [{ store: { $ne: null } }],
  ])('refuses an invalid filter %j', async (query) => {
    const { service } = build();
    await expect(
      service.listMembers(query as never, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('treats a 24-hex search as the account id', async () => {
    const membership = model();
    const user = model();
    const { service } = build({ membership, user });

    await service.listMembers({ search: userId.toHexString() }, NOW);

    expect(user.find).not.toHaveBeenCalled();
    expect(membership.find).toHaveBeenCalledWith({
      source: 'revenuecat',
      user_id: userId,
    });
  });

  it('matches text against email or username through a bounded account lookup', async () => {
    const membership = model();
    const user = model([{ _id: userId }]);
    const { service } = build({ membership, user });

    await service.listMembers({ search: ' a.b+c@x ' }, NOW);

    expect(user.find).toHaveBeenCalledWith({
      $or: [
        { email: { $regex: 'a\\.b\\+c@x', $options: 'i' } },
        { username: { $regex: 'a\\.b\\+c@x', $options: 'i' } },
      ],
    });
    expect(user.findQuery.limit).toHaveBeenCalledWith(200);
    expect(membership.find).toHaveBeenCalledWith({
      source: 'revenuecat',
      user_id: { $in: [userId] },
    });
  });

  it('returns an empty page without scanning memberships when no account matches', async () => {
    const membership = model();
    const user = model([]);
    const { service } = build({ membership, user });

    const page = await service.listMembers({ search: 'nobody' }, NOW);

    expect(membership.find).not.toHaveBeenCalled();
    expect(page).toEqual({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
    });
  });
});

describe('staleVerificationFilter', () => {
  it('matches the reconciliation job and the 24h benefit freshness rule', () => {
    expect(staleVerificationFilter(NOW)).toEqual({
      source: 'revenuecat',
      status: 'active',
      provider_app_user_id: { $type: 'string', $ne: '' },
      $or: [
        { last_verified_at: { $exists: false } },
        { last_verified_at: null },
        { last_verified_at: { $lt: new Date(NOW.getTime() - 24 * HOUR) } },
      ],
    });
  });
});

describe('AdminGoGoPassService.listStaleVerification', () => {
  it('lists the longest-unverified active members first', async () => {
    const membership = model(
      [
        membershipDoc({
          last_verified_at: new Date(NOW.getTime() - 30 * HOUR),
        }),
      ],
      1,
    );
    const { service } = build({ membership });

    const page = await service.listStaleVerification({}, NOW);

    expect(membership.find).toHaveBeenCalledWith(staleVerificationFilter(NOW));
    expect(membership.findQuery.sort).toHaveBeenCalledWith({
      last_verified_at: 1,
      _id: 1,
    });
    expect(page.data[0].verificationStale).toBe(true);
    expect(page.total).toBe(1);
  });
});

describe('toLedgerRow', () => {
  const ledgerId = new Types.ObjectId();
  const doc = {
    _id: ledgerId,
    provider: 'revenuecat',
    verification: 'reported',
    event_id: 'evt-1',
    provider_event_type: 'CANCELLATION',
    event_type: 'refund',
    store: 'app_store',
    store_transaction_id: '2000000123',
    original_transaction_id: '2000000100',
    product_id: 'gogopass_monthly_thb_v2',
    period_type: 'normal',
    environment: 'production',
    price_minor: -4900,
    currency: 'THB',
    reason: 'customer_support',
    purchased_at: new Date('2026-09-01T00:00:00.000Z'),
    expires_at: new Date('2026-10-01T00:00:00.000Z'),
    observed_at: new Date('2026-09-10T00:00:00.000Z'),
    received_at: new Date('2026-09-10T00:00:01.000Z'),
    app_user_id: '9b2f5a8e-1c1d-4a4a-9a9a-1b2c3d4e5f60',
    user_id: userId,
  };

  it('keeps the signed integer amount and drops the pseudonymous app user id', () => {
    const row = toLedgerRow(doc);
    expect(row).toMatchObject({
      id: ledgerId.toHexString(),
      eventType: 'refund',
      providerEventType: 'CANCELLATION',
      store: 'app_store',
      storeTransactionId: '2000000123',
      originalTransactionId: '2000000100',
      priceMinor: -4900,
      currency: 'THB',
      reason: 'customer_support',
      observedAt: '2026-09-10T00:00:00.000Z',
      userId: userId.toHexString(),
    });
    expect(JSON.stringify(row)).not.toContain('9b2f5a8e');
  });

  it('never passes a non-integer amount through as money', () => {
    expect(toLedgerRow({ ...doc, price_minor: 49.5 }).priceMinor).toBeNull();
    expect(
      toLedgerRow({ ...doc, price_minor: undefined }).priceMinor,
    ).toBeNull();
  });
});

describe('AdminGoGoPassService.listLedger', () => {
  it('reads newest first without selecting the app user id', async () => {
    const ledger = model([], 0);
    const { service } = build({ ledger });

    await service.listLedger({});

    expect(ledger.find).toHaveBeenCalledWith({});
    expect(ledger.findQuery.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(ledger.findQuery.select).toHaveBeenCalledWith('-app_user_id');
    expect(ledger.findQuery.maxTimeMS).toHaveBeenCalledWith(
      ADMIN_GOGOPASS_QUERY_MAX_TIME_MS,
    );
  });

  it('filters by event type, store and account', async () => {
    const ledger = model();
    const { service } = build({ ledger });

    await service.listLedger({
      eventType: 'renewal',
      store: 'play_store',
      userId: userId.toHexString(),
    });

    expect(ledger.find).toHaveBeenCalledWith({
      event_type: 'renewal',
      store: 'play_store',
      user_id: userId,
    });
  });

  it.each([[{ eventType: 'chargeback' }], [{ userId: 'not-an-id' }]])(
    'refuses an invalid filter %j',
    async (query) => {
      const { service } = build();
      await expect(service.listLedger(query)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );
});

describe('inboxFailureFilter', () => {
  const stuckBefore = new Date(
    NOW.getTime() - ADMIN_GOGOPASS_INBOX_STUCK_AFTER_MS,
  );
  const stuck = {
    $or: [
      { status: 'processing', processing_expires_at: { $lte: NOW } },
      { status: 'received', createdAt: { $lte: stuckBefore } },
    ],
  };

  it('covers failed, unmatched and stuck rows by default', () => {
    expect(inboxFailureFilter(undefined, NOW)).toEqual({
      $or: [{ status: 'failed' }, { status: 'unmatched' }, ...stuck.$or],
    });
  });

  it('narrows to one kind', () => {
    expect(inboxFailureFilter('failed', NOW)).toEqual({ status: 'failed' });
    expect(inboxFailureFilter('unmatched', NOW)).toEqual({
      status: 'unmatched',
    });
    expect(inboxFailureFilter('stuck', NOW)).toEqual(stuck);
  });
});

describe('toInboxFailureRow', () => {
  it('derives the kind and never exposes the body hash or lease id', () => {
    const id = new Types.ObjectId();
    const row = toInboxFailureRow({
      _id: id,
      event_id: 'evt-9',
      event_type: 'RENEWAL',
      status: 'processing',
      body_sha256: 'b'.repeat(64),
      processing_lease_id: '1f0c3a52-8f2e-4c55-9d7b-3a1e6c9b2d10',
      processing_started_at: new Date(NOW.getTime() - 20 * 60 * 1_000),
      processing_expires_at: new Date(NOW.getTime() - 10 * 60 * 1_000),
      createdAt: new Date(NOW.getTime() - 20 * 60 * 1_000),
      updatedAt: new Date(NOW.getTime() - 20 * 60 * 1_000),
    });
    expect(row).toMatchObject({
      id: id.toHexString(),
      eventId: 'evt-9',
      eventType: 'RENEWAL',
      kind: 'stuck',
      inboxStatus: 'processing',
      failureCode: null,
    });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain('b'.repeat(64));
    expect(serialized).not.toContain('1f0c3a52');
  });

  it('keeps the recorded failure code for a failed row', () => {
    expect(
      toInboxFailureRow({
        _id: new Types.ObjectId(),
        event_id: 'evt-2',
        event_type: 'INITIAL_PURCHASE',
        status: 'failed',
        failure_code: 'ServiceUnavailableException',
      }),
    ).toMatchObject({
      kind: 'failed',
      failureCode: 'ServiceUnavailableException',
    });
  });
});

describe('AdminGoGoPassService.listInboxFailures', () => {
  it('reads the latest failures first', async () => {
    const inbox = model([], 0);
    const { service } = build({ inbox });

    await service.listInboxFailures({ kind: 'unmatched' }, NOW);

    expect(inbox.find).toHaveBeenCalledWith({ status: 'unmatched' });
    expect(inbox.findQuery.sort).toHaveBeenCalledWith({
      updatedAt: -1,
      _id: -1,
    });
    expect(inbox.findQuery.select).toHaveBeenCalledWith(
      '-body_sha256 -processing_lease_id',
    );
  });

  it('refuses an unknown kind', async () => {
    const { service } = build();
    await expect(
      service.listInboxFailures({ kind: 'processed' as never }, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('toRedemptionRow', () => {
  const base = {
    _id: new Types.ObjectId(),
    user_id: userId,
    membership_id: membershipId,
    withdraw_id: new Types.ObjectId(),
    benefit_key: 'withdraw_fee_waiver_v1',
    slot: 1,
    period_start: new Date('2026-09-01T00:00:00.000Z'),
    period_end: new Date('2026-10-01T00:00:00.000Z'),
    base_fee: 30,
    discount_amount: 20,
    final_fee: 10,
    policy_version: 'gogopass-v1',
    createdAt: new Date('2026-09-05T00:00:00.000Z'),
  };

  it('prefers the stored satang fields', () => {
    expect(
      toRedemptionRow({
        ...base,
        base_fee_minor: 3000,
        discount_minor: 2000,
        final_fee_minor: 1000,
      }),
    ).toMatchObject({
      baseFeeMinor: 3000,
      discountMinor: 2000,
      finalFeeMinor: 1000,
      satangSource: 'stored',
    });
  });

  it('reads un-backfilled rows exactly from the floats', () => {
    expect(
      toRedemptionRow({ ...base, base_fee: 25.5, final_fee: 5.5 }),
    ).toMatchObject({
      baseFeeMinor: 2550,
      discountMinor: 2000,
      finalFeeMinor: 550,
      satangSource: 'derived',
    });
  });

  it('shows no money rather than a rounded guess', () => {
    for (const bad of [
      { base_fee: 30.005 },
      { final_fee: 11 },
      {
        base_fee_minor: 3000,
        discount_minor: 2000.5,
        final_fee_minor: 1000,
        final_fee: 11,
      },
    ]) {
      expect(toRedemptionRow({ ...base, ...bad })).toMatchObject({
        baseFeeMinor: null,
        discountMinor: null,
        finalFeeMinor: null,
        satangSource: 'unavailable',
      });
    }
  });
});

describe('AdminGoGoPassService.listRedemptions', () => {
  it('reads newest first and filters by account', async () => {
    const redemption = model([], 0);
    const { service } = build({ redemption });

    await service.listRedemptions({ userId: userId.toHexString() });

    expect(redemption.find).toHaveBeenCalledWith({ user_id: userId });
    expect(redemption.findQuery.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(redemption.findQuery.maxTimeMS).toHaveBeenCalledWith(
      ADMIN_GOGOPASS_QUERY_MAX_TIME_MS,
    );
  });
});

describe('AdminGoGoPassService.getSummary', () => {
  it('returns counts only', async () => {
    const membership = model();
    const inbox = model();
    const counts = [7, 2, 3, 1];
    membership.countDocuments.mockImplementation(() =>
      chain(counts.shift() ?? 0),
    );
    const inboxCounts = [4, 5, 6];
    inbox.countDocuments.mockImplementation(() =>
      chain(inboxCounts.shift() ?? 0),
    );
    const { service } = build({ inbox, membership });

    const summary = await service.getSummary(NOW);

    expect(summary).toEqual({
      members: { active: 7, cancelled: 2, expired: 3 },
      staleVerification: 1,
      inboxFailures: { failed: 4, unmatched: 5, stuck: 6 },
      generatedAt: NOW.toISOString(),
    });
    expect(membership.countDocuments).toHaveBeenCalledWith({
      source: 'revenuecat',
      status: 'active',
    });
    expect(membership.countDocuments).toHaveBeenCalledWith(
      staleVerificationFilter(NOW),
    );
    expect(inbox.countDocuments).toHaveBeenCalledWith(
      inboxFailureFilter('stuck', NOW),
    );
  });
});
