import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { MembershipSchema } from 'src/admin/membership/schemas/membership.schema';
import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';

type LedgerRow = Record<string, unknown>;

/**
 * Applies the erasure's ledger update to the rows its filter matches: a `$or`
 * of equality clauses, then an `$unset`. These are the only shapes it sends.
 */
function unsetMatchingRows(
  rows: LedgerRow[],
  filter: LedgerRow,
  unset: LedgerRow,
): { modifiedCount: number } {
  const clauses: LedgerRow[] = Array.isArray(filter.$or)
    ? (filter.$or as LedgerRow[])
    : [filter];
  let modifiedCount = 0;
  for (const row of rows) {
    const matched = clauses.some((clause) =>
      Object.entries(clause).every(
        ([field, expected]) =>
          row[field] !== undefined && String(row[field]) === String(expected),
      ),
    );
    if (!matched) continue;
    for (const field of Object.keys(unset)) delete row[field];
    modifiedCount += 1;
  }
  return { modifiedCount };
}

describe('GoGoPassAccountLifecycleService', () => {
  it('terminates local entitlement, releases a reservation, and preserves an activated pilot seat', async () => {
    const membershipModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const permitModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const billingLedgerModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    const module = await Test.createTestingModule({
      providers: [
        GoGoPassAccountLifecycleService,
        {
          provide: GoGoPassAccountLifecyclePort,
          useValue: new MongoGoGoPassAccountLifecycleAdapter(
            membershipModel as never,
            permitModel as never,
            billingLedgerModel as never,
          ),
        },
      ],
    }).compile();
    const service = module.get(GoGoPassAccountLifecycleService);
    const userId = new Types.ObjectId();
    const now = new Date('2026-08-10T00:00:00.000Z');

    await service.prepareAnonymization(userId, now);

    expect(membershipModel.updateOne).toHaveBeenCalledWith(
      { source: 'revenuecat', user_id: userId },
      {
        $min: { benefits_terminated_at: now, end_date: now },
        $set: expect.objectContaining({
          last_verified_at: now,
          provider_status: 'account_deleted',
          status: 'expired',
          will_renew: false,
        }),
        $unset: expect.objectContaining({
          provider_app_user_id: '',
          provider_management_url: '',
        }),
      },
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      1,
      { status: 'reserved', user_id: userId },
      expect.objectContaining({
        $set: { status: 'available' },
        $unset: expect.objectContaining({ user_id: '', app_user_id: '' }),
      }),
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      2,
      {
        status: 'purchase_started',
        user_id: userId,
      },
      expect.objectContaining({
        $push: {
          reconciliation_history: {
            $each: [
              {
                action: 'released_on_account_purge',
                at: now,
              },
            ],
            $slice: -20,
          },
        },
        $set: { status: 'available' },
        $unset: expect.objectContaining({
          user_id: '',
          app_user_id: '',
          purchase_started_at: '',
        }),
      }),
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      3,
      {
        status: 'activated',
        user_id: userId,
      },
      {
        $unset: expect.objectContaining({
          user_id: '',
          app_user_id: '',
          reservation_attempt_id: '',
        }),
      },
    );
  });

  it('then the member link comes off their billing ledger rows', async () => {
    const membershipModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const permitModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const billingLedgerModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    const module = await Test.createTestingModule({
      providers: [
        GoGoPassAccountLifecycleService,
        {
          provide: GoGoPassAccountLifecyclePort,
          useValue: new MongoGoGoPassAccountLifecycleAdapter(
            membershipModel as never,
            permitModel as never,
            billingLedgerModel as never,
          ),
        },
      ],
    }).compile();
    const service = module.get(GoGoPassAccountLifecycleService);
    const userId = new Types.ObjectId();

    await service.prepareAnonymization(
      userId,
      new Date('2026-08-10T00:00:00.000Z'),
    );

    expect(billingLedgerModel.updateMany).toHaveBeenCalledWith(
      { $or: [{ user_id: userId }] },
      { $unset: { app_user_id: '', user_id: '' } },
    );
  });

  it('then a blank RevenueCat id adds no clause to the ledger unlink', async () => {
    const membershipModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const permitModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const billingLedgerModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    const module = await Test.createTestingModule({
      providers: [
        GoGoPassAccountLifecycleService,
        {
          provide: GoGoPassAccountLifecyclePort,
          useValue: new MongoGoGoPassAccountLifecycleAdapter(
            membershipModel as never,
            permitModel as never,
            billingLedgerModel as never,
          ),
        },
      ],
    }).compile();
    const service = module.get(GoGoPassAccountLifecycleService);
    const userId = new Types.ObjectId();

    await service.prepareAnonymization(
      userId,
      new Date('2026-08-10T00:00:00.000Z'),
      '   ',
    );

    expect(billingLedgerModel.updateMany).toHaveBeenCalledWith(
      { $or: [{ user_id: userId }] },
      { $unset: { app_user_id: '', user_id: '' } },
    );
  });

  it('then an unlinked ledger row that carries the RevenueCat id loses it too', async () => {
    const userId = new Types.ObjectId();
    const otherUserId = new Types.ObjectId();
    const rows: LedgerRow[] = [
      { event_id: 'evt-linked', user_id: userId, app_user_id: 'rc-1' },
      { event_id: 'evt-unlinked', app_user_id: 'rc-1' },
      { event_id: 'evt-other', user_id: otherUserId, app_user_id: 'rc-2' },
    ];
    const billingLedgerModel = {
      updateMany: jest.fn(
        async (filter: { $or: LedgerRow[] }, update: { $unset: LedgerRow }) =>
          unsetMatchingRows(rows, filter, update.$unset),
      ),
    };
    const module = await Test.createTestingModule({
      providers: [
        GoGoPassAccountLifecycleService,
        {
          provide: GoGoPassAccountLifecyclePort,
          useValue: new MongoGoGoPassAccountLifecycleAdapter(
            {
              updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
            } as never,
            {
              updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
            } as never,
            billingLedgerModel as never,
          ),
        },
      ],
    }).compile();
    const service = module.get(GoGoPassAccountLifecycleService);

    await service.prepareAnonymization(
      userId,
      new Date('2026-08-10T00:00:00.000Z'),
      'rc-1',
    );

    expect(rows).toEqual([
      { event_id: 'evt-linked' },
      { event_id: 'evt-unlinked' },
      { event_id: 'evt-other', user_id: otherUserId, app_user_id: 'rc-2' },
    ]);
  });

  it('persists an explicit benefit-termination cutoff on memberships', () => {
    expect(MembershipSchema.path('benefits_terminated_at')).toBeDefined();
    expect(MembershipSchema.path('benefits_terminated_at')?.instance).toBe(
      'Date',
    );
  });
});

describe('the erasure reports a failure of any of its five writes', () => {
  const WRITES = [
    'membership',
    'reserved',
    'purchase_started',
    'activated',
    'billing',
  ] as const;

  for (const [index, failing] of WRITES.entries()) {
    it(`a failed ${failing} write rejects, and the later writes do not run`, async () => {
      const ran: string[] = [];
      const step = (name: (typeof WRITES)[number]) => async () => {
        ran.push(name);
        if (name === failing) throw new Error('mongo down');
        return { modifiedCount: 1 };
      };
      let permitCalls = 0;
      const service = new GoGoPassAccountLifecycleService(
        new MongoGoGoPassAccountLifecycleAdapter(
          { updateOne: jest.fn(step('membership')) } as never,
          {
            updateMany: jest.fn(() =>
              step(
                (['reserved', 'purchase_started', 'activated'] as const)[
                  permitCalls++
                ],
              )(),
            ),
          } as never,
          { updateMany: jest.fn(step('billing')) } as never,
        ),
      );

      await expect(
        service.prepareAnonymization(new Types.ObjectId(), new Date(), 'rc-1'),
      ).rejects.toThrow('mongo down');
      expect(ran).toEqual(WRITES.slice(0, index + 1));
    });
  }
});
