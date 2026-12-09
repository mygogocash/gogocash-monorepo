import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { ConversionIngestService } from './conversion-ingest.service';
import { CONVERSION_INGEST_PORT_PROVIDER } from './conversion-ingest.mongo.adapter';
import { Deeplink } from './schemas/deeplink.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';

/*
 * #3106: the ingest locks an order's member cashback once it reads the order as
 * Confirmed (`lockConfirmedCashback`): before it writes a partner notice, and
 * again as its last write. The harness is the purchase-terms spec's, with a
 * Mongo-like filter matcher so the lock's guarded writes behave as in Mongo.
 */

/** Mongo-like match for the filters the ingest writes with. */
function matches(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, want]) => {
    const have = row[key];
    if (want === null) return have === undefined || have === null;
    if (typeof want === 'object' && !(want instanceof Date)) {
      const op = want as Record<string, unknown>;
      if ('$exists' in op) return (have !== undefined) === op.$exists;
      if ('$ne' in op) return have !== op.$ne;
      if ('$in' in op) return (op.$in as unknown[]).includes(have ?? null);
      return false;
    }
    return have === want;
  });
}

/**
 * A Mongo-like read: with a projection it returns `_id` and the projected fields
 * the row holds, so the lock reads only the fields it projects (#3106).
 */
function projectRow(
  row: Record<string, unknown>,
  projection?: Record<string, unknown>,
): Record<string, unknown> {
  if (!projection) return { ...row };
  const out: Record<string, unknown> = { _id: row._id };
  for (const key of Object.keys(projection)) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

const PURCHASED = new Date('2026-10-20T10:00:00.000Z');
const OFFER = {
  offer_id: 42,
  source: 'involve',
  max_cap: 50,
  commission_store: 2.94,
};

describe('ConversionIngestService locks the cashback at Confirmed (#3106)', () => {
  const previousLock = process.env.CASHBACK_LOCK_ENABLED;
  const previousPaidOnly = process.env.PAID_ONLY_WITHDRAW_FROM;

  let service: ConversionIngestService;
  let stored: Record<string, unknown> | null;
  let fee: Record<string, unknown> | null;
  let member: Record<string, unknown> | null;
  let conversionModel: {
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
    countDocuments: jest.Mock;
  };

  async function build(lifecycle?: { ingest: jest.Mock }): Promise<void> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        ConversionIngestService,
        USER_READ_PORT_PROVIDER,
        CONVERSION_INGEST_PORT_PROVIDER,
        // #6466 Part 7: the adapter also takes the activation and
        // wallet-adjustment models. The service is given neither here, as
        // before, so both tokens resolve to nothing and its activation and
        // compensation reads stay switched off.
        {
          provide: getModelToken(GototrackActivationEvent.name),
          useValue: undefined,
        },
        { provide: getModelToken(WalletAdjustment.name), useValue: undefined },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        {
          provide: getModelToken(Offer.name),
          useValue: {
            find: jest.fn(() => ({ lean: async () => [{ ...OFFER }] })),
            findOne: jest.fn(() => ({
              select: () => ({ lean: async () => null }),
              lean: async () => null,
            })),
          },
        },
        {
          provide: getModelToken(FeeRate.name),
          useValue: { findOne: jest.fn(() => ({ lean: async () => fee })) },
        },
        {
          provide: getModelToken(Deeplink.name),
          useValue: { exists: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: getModelToken(User.name),
          useValue: {
            findById: jest.fn(() => ({
              lean: () => ({ exec: async () => member }),
            })),
          },
        },
        ...(lifecycle
          ? [{ provide: QuestConversionLifecycleService, useValue: lifecycle }]
          : []),
      ],
    }).compile();
    service = moduleRef.get(ConversionIngestService);
  }

  beforeEach(async () => {
    process.env.CASHBACK_LOCK_ENABLED = '1';
    delete process.env.PAID_ONLY_WITHDRAW_FROM;
    stored = null;
    fee = { system: 30, max_cap: 1000 };
    member = null;
    conversionModel = {
      findOneAndUpdate: jest.fn(async (_filter, update) => {
        const write = update as Record<string, unknown>;
        stored = stored
          ? { ...stored, ...write }
          : { _id: 'row-1', ...write, createdAt: new Date() };
        return stored;
      }),
      // The stored-row read chains select (findPostbackPredecessor, #3114). A
      // projection passed to findOne keeps `_id` and the projected fields only,
      // as Mongo does, so the lock's read is held to the fields it projects.
      findOne: jest.fn((_filter, projection) => ({
        select: () => ({
          lean: async () => (stored ? { ...stored } : null),
        }),
        lean: async () => (stored ? projectRow(stored, projection) : null),
      })),
      updateOne: jest.fn(async (filter: Record<string, unknown>, update) => {
        if (!stored || !matches(stored, filter)) {
          return { modifiedCount: 0 };
        }
        Object.assign(stored, (update as { $set: object }).$set);
        return { modifiedCount: 1 };
      }),
      // The claim attach refuses a conversion id more than one row answers to.
      countDocuments: jest.fn(async () => (stored ? 1 : 0)),
    };
    await build();
  });

  afterEach(() => {
    if (previousLock === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
    else process.env.CASHBACK_LOCK_ENABLED = previousLock;
    if (previousPaidOnly === undefined) {
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
    } else {
      process.env.PAID_ONLY_WITHDRAW_FROM = previousPaidOnly;
    }
  });

  // Offer cap 50, fee 30%: a payout of 40 pays 28; 30 pays 21.
  const providerRow = (overrides: Record<string, unknown> = {}) => ({
    conversion_id: 555,
    offer_id: 42,
    merchant_id: 77,
    offer_name: 'Shop',
    currency: 'THB',
    payout: 100,
    conversion_status: 'pending',
    datetime_conversion: PURCHASED,
    ...overrides,
  });

  /** The `cashback_` lines a logger spy saw, in order. */
  const cashbackLines = (spy: { mock: { calls: unknown[][] } }): string[] =>
    spy.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('cashback_'));

  it('locks the cashback on the write that makes an order Confirmed, and keeps it when the partner later changes the amount', async () => {
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );
    expect(stored).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 50,
      locked_cashback: 28,
      locked_payout: 40,
    });
    expect(stored?.locked_at).toBeInstanceOf(Date);

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );
    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  it('locks an order already Confirmed at its stored amount before a partner change is written', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 40 }),
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );
    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  it('waits for the before_write lock, however slow its read, before it writes the partner change', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 40 }),
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    const read = conversionModel.findOne.getMockImplementation()!;
    conversionModel.findOne.mockImplementation(
      (filter: unknown, projection?: Record<string, unknown>) => {
        const query = read(filter, projection);
        if (!projection || !('locked_cashback' in projection)) return query;
        // The lock's read answers a macrotask later, as a real store can.
        return {
          ...query,
          lean: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            return query.lean();
          },
        };
      },
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );

    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  it('leaves a Pending order to follow the partner', async () => {
    await service.upsertConversion(
      providerRow({ conversion_status: 'pending', payout: 40 }),
    );
    await service.upsertConversion(
      providerRow({ conversion_status: 'pending', payout: 30 }),
    );
    expect(stored?.payout).toBe(30);
    expect(stored).not.toHaveProperty('locked_cashback');
  });

  it('with the switch off, nothing is locked', async () => {
    for (const value of [undefined, '0', 'true']) {
      stored = null;
      if (value === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
      else process.env.CASHBACK_LOCK_ENABLED = value;
      conversionModel.updateOne.mockClear();

      await service.upsertConversion(
        providerRow({ conversion_status: 'approved', payout: 40 }),
      );

      expect([value, stored?.locked_cashback]).toEqual([value, undefined]);
      const lockWrites = conversionModel.updateOne.mock.calls.filter(
        ([filter]) => 'locked_cashback' in (filter as object),
      );
      expect([value, lockWrites]).toEqual([value, []]);
    }
  });

  it('a feed cannot set the lock (it could set its own cashback)', async () => {
    delete process.env.CASHBACK_LOCK_ENABLED;
    await service.upsertConversion(
      providerRow({
        locked_cashback: 999_999,
        locked_payout: 999_999,
        locked_at: new Date(0),
      }),
    );
    const written = conversionModel.findOneAndUpdate.mock.calls[0][1];
    for (const field of ['locked_cashback', 'locked_payout', 'locked_at']) {
      expect(written).not.toHaveProperty(field);
    }
    expect(stored).not.toHaveProperty('locked_cashback');
  });

  it('under the paid-only cut-over, locks an Involve order only once the paid word is recorded, after it (#3107)', async () => {
    process.env.PAID_ONLY_WITHDRAW_FROM = '2026-10-01T00:00:00+07:00';
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );
    expect(stored).not.toHaveProperty('locked_cashback');

    await service.upsertConversion(
      providerRow({ conversion_status: 'paid', payout: 40 }),
      undefined,
      { network: 'involve', word: 'paid' },
    );
    expect(stored).toMatchObject({
      conversion_status: 'approved',
      partner_status: 'paid',
      locked_cashback: 28,
      locked_payout: 40,
    });
    expect(stored?.partner_paid_at).toBeInstanceOf(Date);
  });

  it('a failed lock write never fails the ingest', async () => {
    const base = conversionModel.updateOne.getMockImplementation()!;
    conversionModel.updateOne.mockImplementation(
      async (filter: Record<string, unknown>, update: unknown) => {
        if ('locked_cashback' in filter) throw new Error('lock write down');
        return base(filter, update);
      },
    );

    await expect(
      service.upsertConversion(
        providerRow({ conversion_status: 'approved', payout: 40 }),
      ),
    ).resolves.not.toBeNull();
    expect(stored).toMatchObject({ payout: 40, conversion_status: 'approved' });
    expect(stored).not.toHaveProperty('locked_cashback');
  });

  it('logs cashback_locked once per lock, naming the stage', async () => {
    const log = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'log',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );

    expect(
      log.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('cashback_')),
    ).toEqual(['cashback_locked conversion_id=555 stage=after_write']);
  });

  it('warns when a lock loses its race, naming the stage and the reason', async () => {
    const base = conversionModel.updateOne.getMockImplementation()!;
    conversionModel.updateOne.mockImplementation(
      async (filter: Record<string, unknown>, update: unknown) => {
        if ('locked_cashback' in filter) return { modifiedCount: 0 };
        return base(filter, update);
      },
    );
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );

    expect(
      warn.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('cashback_')),
    ).toEqual([
      'cashback_not_locked conversion_id=555 stage=after_write reason=raced',
    ]);
  });

  it('warns cashback_lock_failed, naming the stage and the error, when the lock write throws', async () => {
    const base = conversionModel.updateOne.getMockImplementation()!;
    conversionModel.updateOne.mockImplementation(
      async (filter: Record<string, unknown>, update: unknown) => {
        if ('locked_cashback' in filter) throw new Error('lock write down');
        return base(filter, update);
      },
    );
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );

    expect(
      warn.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('cashback_')),
    ).toEqual([
      'cashback_lock_failed conversion_id=555 stage=after_write reason=Error',
    ]);
  });

  it('warns cashback_not_locked at both stages when an Off cap has no readable global limit', async () => {
    fee = { system: 30 };
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 2000 }),
      terms_fee_percent: 30,
      terms_max_cap: 0,
      createdAt: PURCHASED,
    };
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 2000 }),
    );

    expect(stored).not.toHaveProperty('locked_cashback');
    expect(
      warn.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('cashback_')),
    ).toEqual([
      'cashback_not_locked conversion_id=555 stage=before_write reason=fee_limit_unreadable',
      'cashback_not_locked conversion_id=555 stage=after_write reason=fee_limit_unreadable',
    ]);
  });

  it('warns cashback_not_locked before the write when the stored payout cannot be read', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved' }),
      payout: '40',
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );

    expect(
      warn.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('cashback_')),
    ).toEqual([
      'cashback_not_locked conversion_id=555 stage=before_write reason=payout_unreadable',
    ]);
    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 21,
      locked_payout: 30,
    });
  });

  it('leaves a stored payout of 0 unlocked, so the next real partner amount is the one locked', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved' }),
      payout: 0,
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    const log = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'log',
    );
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );

    // payout_zero is expected, so it is logged, not warned (#3106).
    expect(cashbackLines(log)).toEqual([
      'cashback_not_locked conversion_id=555 stage=before_write reason=payout_zero',
      'cashback_locked conversion_id=555 stage=after_write',
    ]);
    expect(cashbackLines(warn)).toEqual([]);
    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 21,
      locked_payout: 30,
    });
  });

  it('logs payout_zero at log level, not as a warning, at both stages while the order stays at 0', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved' }),
      payout: 0,
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    const log = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'log',
    );
    const warn = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'warn',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 0 }),
    );

    expect(cashbackLines(log)).toEqual([
      'cashback_not_locked conversion_id=555 stage=before_write reason=payout_zero',
      'cashback_not_locked conversion_id=555 stage=after_write reason=payout_zero',
    ]);
    expect(cashbackLines(warn)).toEqual([]);
    expect(stored).not.toHaveProperty('locked_cashback');
  });

  it('in the lifecycle branch, locks the order the write made Confirmed, as the last step', async () => {
    const lifecycle = {
      ingest: jest.fn(async (payload: Record<string, unknown>) => {
        stored = { ...(stored ?? {}), ...payload };
        return {
          outcome: 'applied',
          from_status: 'pending',
          to_status: 'approved',
          transition_version: 2,
        };
      }),
    };
    await build(lifecycle);
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'pending', payout: 40 }),
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(stored).toMatchObject({
      conversion_status: 'approved',
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  /** A lifecycle stub that writes the payload, as the real write does, and reports `outcome`. */
  const lifecycleReporting = (outcome: Record<string, unknown>) => ({
    ingest: jest.fn(async (payload: Record<string, unknown>) => {
      stored = { ...(stored ?? {}), ...payload };
      return outcome;
    }),
  });

  it('in the lifecycle branch, locks an order already Confirmed at its stored amount before the partner change is written', async () => {
    await build(
      lifecycleReporting({
        outcome: 'applied',
        from_status: 'approved',
        to_status: 'approved',
        transition_version: 3,
      }),
    );
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 40 }),
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 30 }),
    );

    expect(stored).toMatchObject({
      payout: 30,
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  it('in the lifecycle branch, logs the lock made as the last step with stage=after_write', async () => {
    await build(
      lifecycleReporting({
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        transition_version: 2,
      }),
    );
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'pending', payout: 40 }),
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };
    const log = jest.spyOn(
      (service as unknown as { logger: Logger }).logger,
      'log',
    );

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
    );

    expect(cashbackLines(log)).toEqual([
      'cashback_locked conversion_id=555 stage=after_write',
    ]);
  });

  it('in the lifecycle branch, an Involve order this write approves is locked only once its approval time is stamped (#3107)', async () => {
    process.env.PAID_ONLY_WITHDRAW_FROM = '2026-10-21T00:00:00+07:00';
    await build(
      lifecycleReporting({
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        transition_version: 2,
      }),
    );
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'pending', payout: 40 }),
      source: 'involve',
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
    };

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 40 }),
      undefined,
      { network: 'involve', word: 'approved' },
    );

    expect(stored?.partner_approved_at).toBeInstanceOf(Date);
    expect(stored).not.toHaveProperty('locked_cashback');
  });

  it('in the lifecycle branch, a paid word on an approved Involve order locks it after the word is recorded (#3107)', async () => {
    process.env.PAID_ONLY_WITHDRAW_FROM = '2026-10-21T00:00:00+07:00';
    await build(
      lifecycleReporting({
        outcome: 'duplicate',
        from_status: 'approved',
        to_status: 'approved',
        transition_version: 3,
      }),
    );
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 40 }),
      source: 'involve',
      terms_fee_percent: 30,
      terms_max_cap: 50,
      partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
      createdAt: PURCHASED,
    };

    await service.upsertConversion(
      providerRow({ conversion_status: 'paid', payout: 40 }),
      undefined,
      { network: 'involve', word: 'paid' },
    );

    expect(stored).toMatchObject({
      partner_status: 'paid',
      locked_cashback: 28,
      locked_payout: 40,
    });
  });

  it('locks an order on an Off saved cap at the live global limit, read through the Fee Structure', async () => {
    stored = {
      _id: 'row-1',
      ...providerRow({ conversion_status: 'approved', payout: 2000 }),
      source: 'involve',
      terms_fee_percent: 30,
      terms_max_cap: 0,
      createdAt: PURCHASED,
    };

    await service.upsertConversion(
      providerRow({ conversion_status: 'approved', payout: 2000 }),
    );

    // 2000 x 0.7 = 1400, capped at the live limit of 1000 set in beforeEach.
    expect(stored).toMatchObject({
      terms_max_cap: 0,
      locked_cashback: 1000,
      locked_payout: 2000,
    });
  });

  describe('a reviewed hold release or claim attach that approves an order locks it at once (#3106)', () => {
    const RELEASED_AT = new Date('2026-10-29T03:00:00.000Z');
    const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3106';
    const appliedFromHold = {
      outcome: 'applied',
      from_status: 'quarantined',
      to_status: 'approved',
      transition_version: 2,
    };

    /** A held order the partner approved, with saved terms (cap 50, fee 30%). */
    const heldRow = (overrides: Record<string, unknown> = {}) => ({
      _id: 'row-1',
      ...providerRow({ conversion_status: 'quarantined', payout: 40 }),
      flagged: true,
      raw: { original_conversion_status: 'approved' },
      terms_fee_percent: 30,
      terms_max_cap: 50,
      createdAt: PURCHASED,
      ...overrides,
    });
    const heldForRelease = (overrides: Record<string, unknown> = {}) =>
      heldRow({ flag_reason: 'unmatched_attribution', ...overrides });
    const heldForAttach = () =>
      heldRow({ source: 'involve', flag_reason: 'unattributed_manual_link' });

    const release = () =>
      service.releaseQuarantinedAttribution('555', {
        reviewedBy: 'ops@gogocash.co',
        now: RELEASED_AT,
      });
    const attach = () =>
      service.attachClaimMemberToUnattributedConversion('555', {
        userId: USER_ID,
        reviewedBy: 'ops@gogocash.co',
        reason: 'Member missing-order claim (#3106 lock)',
        idempotencyKey: 'claim-attach-3106-lock-0001',
        verifyStateHash: () => true,
        audit: async () => undefined,
        now: RELEASED_AT,
      });
    const lockWrites = () =>
      conversionModel.updateOne.mock.calls.filter(
        ([filter]) => 'locked_cashback' in (filter as object),
      );

    it('a hold release that approves an order locks its cashback right after the release, logged as after_release', async () => {
      await build(lifecycleReporting(appliedFromHold));
      stored = heldForRelease();
      const log = jest.spyOn(
        (service as unknown as { logger: Logger }).logger,
        'log',
      );

      await expect(release()).resolves.toMatchObject({
        released: true,
        restored_status: 'approved',
      });

      expect(stored).toMatchObject({
        conversion_status: 'approved',
        locked_cashback: 28,
        locked_payout: 40,
      });
      expect(stored?.locked_at).toBeInstanceOf(Date);
      expect(cashbackLines(log)).toEqual([
        'cashback_locked conversion_id=555 stage=after_release',
      ]);
    });

    it('a hold release locks an order on an Off saved cap at the live global limit', async () => {
      await build(lifecycleReporting(appliedFromHold));
      stored = heldForRelease({ payout: 2000, terms_max_cap: 0 });

      await expect(release()).resolves.toMatchObject({ released: true });

      // 2000 x 0.7 = 1400, capped at the live limit of 1000 set in beforeEach.
      expect(stored).toMatchObject({
        terms_max_cap: 0,
        locked_cashback: 1000,
        locked_payout: 2000,
      });
    });

    it('with the switch off, a hold release locks nothing', async () => {
      delete process.env.CASHBACK_LOCK_ENABLED;
      await build(lifecycleReporting(appliedFromHold));
      stored = heldForRelease();

      await expect(release()).resolves.toMatchObject({ released: true });

      expect(stored).not.toHaveProperty('locked_cashback');
      expect(lockWrites()).toEqual([]);
    });

    it('under the paid-only cut-over, a release that approves an Involve order the partner has not paid locks nothing (#3107)', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-10-21T00:00:00+07:00';
      await build(lifecycleReporting(appliedFromHold));
      stored = heldForRelease({ source: 'involve' });
      const log = jest.spyOn(
        (service as unknown as { logger: Logger }).logger,
        'log',
      );
      const warn = jest.spyOn(
        (service as unknown as { logger: Logger }).logger,
        'warn',
      );

      await expect(release()).resolves.toMatchObject({ released: true });

      expect(stored?.partner_approved_at).toEqual(RELEASED_AT);
      expect(stored).not.toHaveProperty('locked_cashback');
      expect([...cashbackLines(log), ...cashbackLines(warn)]).toEqual([]);
    });

    it('a failed lock write never fails the release, and is warned as after_release', async () => {
      await build(lifecycleReporting(appliedFromHold));
      stored = heldForRelease();
      const base = conversionModel.updateOne.getMockImplementation()!;
      conversionModel.updateOne.mockImplementation(
        async (filter: Record<string, unknown>, update: unknown) => {
          if ('locked_cashback' in filter) throw new Error('lock write down');
          return base(filter, update);
        },
      );
      const warn = jest.spyOn(
        (service as unknown as { logger: Logger }).logger,
        'warn',
      );

      await expect(release()).resolves.toMatchObject({
        released: true,
        restored_status: 'approved',
      });

      expect(stored).toMatchObject({ conversion_status: 'approved' });
      expect(stored).not.toHaveProperty('locked_cashback');
      expect(cashbackLines(warn)).toEqual([
        'cashback_lock_failed conversion_id=555 stage=after_release reason=Error',
      ]);
    });

    it('a claim attach that approves an order locks its cashback right after the attach, logged as after_claim_attach', async () => {
      await build(lifecycleReporting(appliedFromHold));
      member = { market: 'TH', disabled: false, deletion_requested_at: null };
      stored = heldForAttach();
      const log = jest.spyOn(
        (service as unknown as { logger: Logger }).logger,
        'log',
      );

      await expect(attach()).resolves.toMatchObject({
        attached: true,
        restored_status: 'approved',
      });

      expect(stored).toMatchObject({
        conversion_status: 'approved',
        attribution_source: 'member_claim',
        locked_cashback: 28,
        locked_payout: 40,
      });
      expect(stored?.locked_at).toBeInstanceOf(Date);
      expect(cashbackLines(log)).toEqual([
        'cashback_locked conversion_id=555 stage=after_claim_attach',
      ]);
    });

    it('with the switch off, a claim attach locks nothing', async () => {
      delete process.env.CASHBACK_LOCK_ENABLED;
      await build(lifecycleReporting(appliedFromHold));
      member = { market: 'TH', disabled: false, deletion_requested_at: null };
      stored = heldForAttach();

      await expect(attach()).resolves.toMatchObject({ attached: true });

      expect(stored).not.toHaveProperty('locked_cashback');
      expect(lockWrites()).toEqual([]);
    });
  });
});
