import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';
import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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
 * #3114: a partner row for an order the member was compensated for is held as
 * `order_compensated` in every lane that carries the order number (Involve).
 * The AccessTrade and Optimise mappers carry no order number in an adv_sub
 * field, so their rows are not keyed (I10, I10b; a residual risk in the PR
 * body). A row that already pays is never moved (money is never taken back).
 * These cases run the ingest with the
 * lifecycle left out, so the direct write at the end of storeConversion stores
 * the row in a fake store, except where a case says otherwise.
 */

const MEMBER = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const COMPENSATION_ID = '6a1b2c3d4e5f60718293a4b5';
const COMPENSATION_AT = new Date('2026-10-20T03:00:00.000Z');
const PURCHASED = new Date('2026-10-20T10:00:00.000Z');
const MINTED = new Date('2026-10-01T00:00:00.000Z');

type Row = Record<string, unknown>;

/** The compensation the admin wallet wrote for the order (#3114). */
const COMPENSATION = {
  _id: new Types.ObjectId(COMPENSATION_ID),
  createdAt: COMPENSATION_AT,
};

/** The Lazada order a member's partner row carries, tagged to the member. */
function lazadaRow(overrides: Row = {}): Row {
  return {
    conversion_id: 900003524,
    offer_id: 4648,
    merchant_id: 1,
    offer_name: 'Lazada Talent TH',
    adv_sub2: 'LZ2410ABC123',
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'THB',
    sale_amount: 1000,
    payout: 30,
    conversion_status: 'approved',
    datetime_conversion: PURCHASED,
    ...overrides,
  };
}

/** The Shopee line: the order is the second part of adv_sub1 (#3093). */
function shopeeRow(overrides: Row = {}): Row {
  return {
    conversion_id: 900003634,
    offer_id: 4700,
    merchant_id: 9,
    offer_name: 'Shopee TH',
    adv_sub1: 'CHK9988|2410SHP123456',
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'THB',
    sale_amount: 900,
    payout: 20,
    conversion_status: 'approved',
    datetime_conversion: PURCHASED,
    ...overrides,
  };
}

describe('ConversionIngestService holds a compensated order (#3114)', () => {
  let service: ConversionIngestService;
  let stored: Row | null;
  let walletFilters: Row[];
  let compensations: Record<string, Row>;
  let deeplinkExists: jest.Mock;
  let conversionModel: {
    findOne: jest.Mock;
    countDocuments: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
  };
  let walletAdjustmentModel: { findOne: jest.Mock };
  let lifecycle: { ingest: jest.Mock };

  async function build(
    options: { mint?: boolean; lifecycle?: boolean; catalogue?: boolean } = {},
  ): Promise<void> {
    const mint = options.mint ?? true;
    const catalogue = options.catalogue ?? true;
    deeplinkExists = jest.fn(async () => (mint ? { _id: 'mint' } : null));
    lifecycle = {
      ingest: jest.fn(async () => ({
        outcome: 'legacy_applied',
        transition_version: 1,
      })),
    };
    const providers: unknown[] = [
      ConversionIngestService,
      USER_READ_PORT_PROVIDER,
      CONVERSION_INGEST_PORT_PROVIDER,
      // #6466 Part 7: the adapter also takes the activation model. The
      // service is given none here, as before, so the token resolves to
      // nothing and its activation reads stay switched off; the
      // wallet-adjustment model below is shared by both, as in production.
      {
        provide: getModelToken(GototrackActivationEvent.name),
        useValue: undefined,
      },
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      {
        provide: getModelToken(Offer.name),
        useValue: {
          // The Involve catalogue answers the explicit lookup; resolveMerchantId
          // needs it for the postback lane, which carries no merchant id.
          findOne: jest.fn((filter: Row) => {
            const hit =
              catalogue &&
              filter.offer_id === 4648 &&
              filter.source === 'involve'
                ? { merchant_id: 1, offer_name: 'Lazada Talent TH' }
                : null;
            const query = {
              select: () => query,
              lean: async () => hit,
            };
            return query;
          }),
          find: jest.fn(() => ({ lean: async () => [] })),
        },
      },
      {
        provide: getModelToken(FeeRate.name),
        useValue: {
          findOne: jest.fn(() => ({
            lean: async () => ({ system: 30, max_cap: 1000 }),
          })),
        },
      },
      {
        provide: getModelToken(Deeplink.name),
        useValue: {
          exists: deeplinkExists,
          // The first mint, for the postback clock check (SEC-9).
          findOne: jest.fn(() => {
            const query = {
              sort: () => query,
              select: () => query,
              lean: async () => ({ createdAt: MINTED }),
            };
            return query;
          }),
        },
      },
      {
        provide: getModelToken(User.name),
        useValue: {
          findById: jest.fn(() =>
            queryReturning({
              _id: new Types.ObjectId(MEMBER),
              market: 'TH',
              disabled: false,
              deletion_requested_at: null,
            }),
          ),
        },
      },
      {
        provide: getModelToken(WalletAdjustment.name),
        useValue: walletAdjustmentModel,
      },
    ];
    if (options.lifecycle) {
      providers.push({
        provide: QuestConversionLifecycleService,
        useValue: lifecycle,
      });
    }
    const moduleRef = await Test.createTestingModule({
      providers: providers as never,
    }).compile();
    service = moduleRef.get(ConversionIngestService);
  }

  beforeEach(async () => {
    stored = null;
    walletFilters = [];
    compensations = {
      LZ2410ABC123: COMPENSATION,
      '2410SHP123456': COMPENSATION,
    };
    conversionModel = {
      findOne: jest.fn(() => queryReturning(stored ? { ...stored } : null)),
      countDocuments: jest.fn(() => queryReturning(stored ? 1 : 0)),
      findOneAndUpdate: jest.fn(async (_filter: Row, update: Row) => {
        stored = stored
          ? { ...stored, ...update }
          : { _id: 'row-1', ...update, createdAt: new Date() };
        return stored;
      }),
      updateOne: jest.fn(async (filter: Row, update: { $set?: Row }) => {
        const guard = Object.keys(filter).find((key) => key !== '_id');
        if (!stored || (guard && stored[guard] !== undefined)) {
          return { modifiedCount: 0 };
        }
        Object.assign(stored, update.$set);
        return { modifiedCount: 1 };
      }),
    };
    // The compensation lookup: the member's own compensation, by order key.
    walletAdjustmentModel = {
      findOne: jest.fn((filter: Row) => {
        walletFilters.push(filter);
        // The hold reads its keys in one `$in` (#3114); a string is one key.
        const key = filter['compensation_order.order_number_key'];
        const keys: unknown[] =
          typeof key === 'string'
            ? [key]
            : (((key as Row | undefined)?.$in as unknown[] | undefined) ?? []);
        const hitKey = keys.find(
          (candidate): candidate is string =>
            typeof candidate === 'string' && candidate in compensations,
        );
        const hit =
          String(filter.user_id) === MEMBER && hitKey !== undefined
            ? compensations[hitKey]
            : undefined;
        const query = {
          sort: () => query,
          select: () => query,
          lean: async () => (hit ? { ...hit } : null),
        };
        return query;
      }),
    };
    await build();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('I1: holds an approved order the member was compensated for, and names the compensation', async () => {
    await service.upsertConversion(lazadaRow());
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: 'order_compensated',
      raw: {
        original_conversion_status: 'approved',
        compensation_adjustment_id: COMPENSATION_ID,
        compensated_at: '2026-10-20T03:00:00.000Z',
      },
    });
  });

  it('I2: holds a pending order the same way', async () => {
    await service.upsertConversion(lazadaRow({ conversion_status: 'pending' }));
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'order_compensated',
      raw: { original_conversion_status: 'pending' },
    });
  });

  it('I3: stores a rejection as rejected, and never looks up the compensation', async () => {
    await service.upsertConversion(
      lazadaRow({ conversion_status: 'rejected' }),
    );
    expect(stored).toMatchObject({ conversion_status: 'rejected' });
    expect(walletAdjustmentModel.findOne).not.toHaveBeenCalled();
  });

  it("I4: leaves an order alone when the compensation is another member's", async () => {
    await service.upsertConversion(lazadaRow({ aff_sub1: `user_id:${OTHER}` }));
    expect(stored).toMatchObject({ conversion_status: 'approved' });
  });

  it('I5: stores an order with no readable order number as approved, with no lookup', async () => {
    await service.upsertConversion(lazadaRow({ adv_sub2: '' }));
    expect(stored).toMatchObject({ conversion_status: 'approved' });
    expect(walletAdjustmentModel.findOne).not.toHaveBeenCalled();
  });

  it('I6: holds an approved Shopee line by the order in adv_sub1', async () => {
    await service.upsertConversion(shopeeRow());
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'order_compensated',
      raw: { compensation_adjustment_id: COMPENSATION_ID },
    });
    expect(walletFilters).toContainEqual(
      expect.objectContaining({
        'compensation_order.order_number_key': {
          $in: expect.arrayContaining(['2410SHP123456']),
        },
      }),
    );
  });

  it('I7: a pull with no mint is held as order_compensated, keeping the attribution hold as the original', async () => {
    await build({ mint: false });
    await service.upsertFromAuthoritativePull(lazadaRow(), 'involve');
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'order_compensated',
      raw: {
        original_flag_reason: 'unmatched_attribution',
        original_conversion_status: 'approved',
      },
    });
  });

  it('I8: an order the integrity guard holds keeps its own reason', async () => {
    await service.upsertFromAuthoritativePull(
      lazadaRow({ payout: 99999999 }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'amount_out_of_range',
    });
  });

  it('I9: a matched Involve postback that is pending is held, and the notice still reports upserted', async () => {
    const outcome = await service.upsertFromPostback({
      conversion_id: '900003524',
      offer_id: '4648',
      status: 'pending',
      aff_sub: `user_id:${MEMBER}`,
      adv_sub2: 'LZ2410ABC123',
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-10-20 10:00:00',
    });
    expect(outcome).toBe('upserted');
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'order_compensated',
    });
  });

  it('I10: an AccessTrade row from the real mapper is not held, because no adv_sub field carries its order (residual risk, see the PR body)', async () => {
    // The mapper keeps the AccessTrade order in raw.orderId only. The reader
    // reads adv_sub fields, so it finds no order: no key, no lookup, no hold.
    const mapped = mapAccesstradeConversionToConversionPayload({
      orderId: 'LZ2410ABC123',
      campaignId: 4648,
      campaignName: 'Lazada TH',
      uid: MEMBER,
      status: 'pending',
      totalAmount: 1000,
      reward: 30,
      conversionTime: PURCHASED.toISOString(),
    });
    if (!mapped) throw new Error('the AccessTrade mapper refused the fixture');

    await service.upsertFromNetworkPostback(mapped, 'accesstrade');

    expect(stored).toMatchObject({
      source: 'accesstrade',
      conversion_status: 'pending',
    });
    expect(stored).not.toHaveProperty('flag_reason', 'order_compensated');
    expect(walletFilters).toEqual([]);
  });

  it('I10b: an Optimise row from the real mapper is not held, for the same reason', async () => {
    const mapped = mapOptimiseConversionToConversionPayload({
      conversionId: 'OPT-900003524',
      productId: 4648,
      campaignName: 'Lazada TH',
      uid: MEMBER,
      orderId: 'LZ2410ABC123',
      status: 'pending',
      orderValue: 1000,
      commission: 30,
      conversionDate: PURCHASED.toISOString(),
    });
    if (!mapped) throw new Error('the Optimise mapper refused the fixture');

    await service.upsertFromNetworkPostback(mapped, 'optimise');

    expect(stored).toMatchObject({
      source: 'optimise',
      conversion_status: 'pending',
    });
    expect(stored).not.toHaveProperty('flag_reason', 'order_compensated');
    expect(walletFilters).toEqual([]);
  });

  it('I15: an Involve postback for an offer missing from the catalogue (merchant_id 0) is held, because the order number still names the row', async () => {
    await build({ catalogue: false });

    const outcome = await service.upsertFromPostback({
      conversion_id: '900003524',
      offer_id: '4648',
      status: 'pending',
      aff_sub: `user_id:${MEMBER}`,
      adv_sub2: 'LZ2410ABC123',
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-10-20 10:00:00',
    });

    expect(outcome).toBe('upserted');
    expect(stored).toMatchObject({
      merchant_id: 0,
      conversion_status: 'quarantined',
      flag_reason: 'order_compensated',
    });
  });

  it('I11: a row that already pays is never moved (money is never taken back)', async () => {
    stored = {
      _id: 'row-1',
      conversion_id: 900003524,
      source: 'involve',
      conversion_status: 'approved',
      user_id: new Types.ObjectId(MEMBER),
      createdAt: new Date('2026-10-21T00:00:00.000Z'),
    };

    await service.upsertConversion(lazadaRow(), {
      adapter: 'admin',
      authoritative: true,
    });

    const written = conversionModel.findOneAndUpdate.mock.calls[0][1] as Row;
    expect(written).toMatchObject({ conversion_status: 'approved' });
    expect(written).not.toHaveProperty('flag_reason', 'order_compensated');
  });

  it('I11: the skip for a row that already pays is logged as compensated_order_already_paid', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    stored = {
      _id: 'row-1',
      conversion_id: 900003524,
      source: 'involve',
      conversion_status: 'approved',
      user_id: new Types.ObjectId(MEMBER),
      createdAt: new Date('2026-10-21T00:00:00.000Z'),
    };

    await service.upsertConversion(lazadaRow(), {
      adapter: 'admin',
      authoritative: true,
    });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('compensated_order_already_paid'),
    );
  });

  it('I12: the lookup is scoped to the member, the compensation type and the order key', async () => {
    await service.upsertConversion(lazadaRow());
    expect(walletFilters).toContainEqual({
      user_id: new Types.ObjectId(MEMBER),
      type: 'credit',
      reward_kind: 'compensation',
      'compensation_order.order_number_key': { $in: ['LZ2410ABC123'] },
    });
  });

  describe('claim-attach and release', () => {
    const HELD_SHOPEE_ROW: Row = {
      _id: new Types.ObjectId(),
      conversion_id: 900003634,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
      flagged: true,
      offer_id: 4700,
      merchant_id: 9,
      offer_name: 'Shopee TH',
      adv_sub1: 'CHK9988|2410SHP123456',
      aff_sub1: '',
      currency: 'THB',
      sale_amount: 900,
      payout: 20,
      datetime_conversion: PURCHASED,
      raw: { original_conversion_status: 'approved' },
    };

    it('I13: a member compensated for the Shopee order cannot claim its held row', async () => {
      await build({ lifecycle: true });
      stored = { ...HELD_SHOPEE_ROW };
      const claimant = MEMBER;

      const preview = await service.previewClaimAttach('900003634', claimant);
      expect(preview).toMatchObject({
        attachable: false,
        reason: 'order_compensated',
      });

      const result = await service.attachClaimMemberToUnattributedConversion(
        '900003634',
        {
          userId: claimant,
          reviewedBy: 'ops@gogocash.co',
          reason: 'Member missing-order claim (#3114)',
          orderId: '2410SHP123456',
          idempotencyKey: 'claim-3114-key-0001',
          verifyStateHash: () => true,
          audit: async () => undefined,
        },
      );
      expect(result).toMatchObject({
        attached: false,
        reason: 'order_compensated',
      });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    });

    it('I14: a row held as order_compensated is refused by release (wrong_flag_reason)', async () => {
      await build({ lifecycle: true });
      stored = {
        ...HELD_SHOPEE_ROW,
        flag_reason: 'order_compensated',
        raw: {
          original_conversion_status: 'approved',
          original_flag_reason: 'unmatched_attribution',
          compensation_adjustment_id: COMPENSATION_ID,
          compensated_at: '2026-10-20T03:00:00.000Z',
        },
      };

      await expect(
        service.releaseQuarantinedAttribution('900003634', {
          reviewedBy: 'ops@gogocash.co',
        }),
      ).resolves.toEqual({ released: false, reason: 'wrong_flag_reason' });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    });

    it('I16: a member compensated for the order cannot claim an untagged row that names it in adv_sub1 (#3114)', async () => {
      await build({ lifecycle: true });
      stored = {
        _id: new Types.ObjectId(),
        conversion_id: 900003524,
        source: 'involve',
        conversion_status: 'quarantined',
        flag_reason: 'unattributed_manual_link',
        flagged: true,
        offer_id: 4648,
        merchant_id: 1,
        offer_name: 'Lazada Talent TH',
        adv_sub1: 'LZ2410ABC123',
        adv_sub2: 'Talent Shampoo 250ml',
        aff_sub1: '',
        currency: 'THB',
        sale_amount: 1000,
        payout: 30,
        datetime_conversion: PURCHASED,
        raw: { original_conversion_status: 'approved' },
      };

      const preview = await service.previewClaimAttach('900003524', MEMBER);
      expect(preview).toMatchObject({
        attachable: false,
        reason: 'order_compensated',
      });

      const result = await service.attachClaimMemberToUnattributedConversion(
        '900003524',
        {
          userId: MEMBER,
          reviewedBy: 'ops@gogocash.co',
          reason: 'Member missing-order claim (#3114)',
          orderId: 'LZ2410ABC123',
          idempotencyKey: 'claim-3114-key-0016',
          verifyStateHash: () => true,
          audit: async () => undefined,
        },
      );
      expect(result).toMatchObject({
        attached: false,
        reason: 'order_compensated',
      });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    });
  });
});
