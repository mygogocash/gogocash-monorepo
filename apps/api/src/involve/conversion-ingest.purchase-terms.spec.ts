import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { ConversionIngestService } from './conversion-ingest.service';
import { CONVERSION_INGEST_PORT_PROVIDER } from './conversion-ingest.mongo.adapter';
import { Deeplink } from './schemas/deeplink.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';

/*
 * #3106: the ingest that FIRST stores a purchase saves the brand terms in
 * force (`terms_*`), once, after the write. A purchase that already existed
 * is never stamped by a later ingest, so its amount is not quietly re-priced.
 *
 * The fake store mimics Mongoose timestamps: `createdAt` is set when the row
 * is inserted and kept on every later write.
 */

const PURCHASED = new Date('2026-10-20T10:00:00.000Z');
const OFFER = {
  offer_id: 42,
  source: 'involve',
  max_cap: 50,
  commission_store: 2.94,
};

describe('ConversionIngestService purchase-time terms (#3106)', () => {
  let service: ConversionIngestService;
  let stored: Record<string, unknown> | null;
  let fee: Record<string, unknown> | null;
  let conversionModel: {
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };

  async function build(): Promise<void> {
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
              lean: () => ({ exec: async () => null }),
            })),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(ConversionIngestService);
  }

  beforeEach(async () => {
    stored = null;
    fee = { system: 30, max_cap: 1000 };
    conversionModel = {
      findOneAndUpdate: jest.fn(async (_filter, update) => {
        const write = update as Record<string, unknown>;
        stored = stored
          ? { ...stored, ...write }
          : { _id: 'row-1', ...write, createdAt: new Date() };
        return stored;
      }),
      // The stored-row read chains select (findPostbackPredecessor, #3114).
      findOne: jest.fn(() => ({
        select: () => ({
          lean: async () => (stored ? { ...stored } : null),
        }),
        lean: async () => (stored ? { ...stored } : null),
      })),
      updateOne: jest.fn(async (filter: Record<string, unknown>, update) => {
        const guard = Object.keys(filter).find((key) => key !== '_id');
        if (!stored || (guard && stored[guard] !== undefined)) {
          return { modifiedCount: 0 };
        }
        Object.assign(stored, (update as { $set: object }).$set);
        return { modifiedCount: 1 };
      }),
    };
    await build();
  });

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

  it('saves the terms in force on a new purchase, after the write', async () => {
    await service.upsertConversion(providerRow());
    expect(stored).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 50,
      terms_member_rate: 2.94,
    });
    expect(stored?.terms_snapshot_at).toBeInstanceOf(Date);
    // The stored payout is the partner's, untouched.
    expect(stored?.payout).toBe(100);
  });

  it('a feed cannot set the terms (it could set its own fee)', async () => {
    await service.upsertConversion(
      providerRow({
        terms_fee_percent: 0,
        terms_max_cap: 999_999,
        terms_member_rate: 99,
        terms_snapshot_at: new Date(0),
      }),
    );
    const written = conversionModel.findOneAndUpdate.mock.calls[0][1];
    for (const field of [
      'terms_fee_percent',
      'terms_max_cap',
      'terms_member_rate',
      'terms_snapshot_at',
    ]) {
      expect(written).not.toHaveProperty(field);
    }
    expect(stored).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 50 });
  });

  it('keeps the first terms when the fee changes before the next notice', async () => {
    await service.upsertConversion(providerRow());
    fee = { system: 40, max_cap: 1000 };
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved' }),
    );
    expect(stored).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 50 });
  });

  it('never stamps a purchase stored before this ingest (existing orders keep the live terms)', async () => {
    stored = {
      _id: 'row-1',
      conversion_id: 555,
      offer_id: 42,
      source: 'involve',
      payout: 100,
      currency: 'THB',
      conversion_status: 'pending',
      datetime_conversion: PURCHASED,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    };
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved' }),
    );
    expect(stored).not.toHaveProperty('terms_fee_percent');
    expect(stored).not.toHaveProperty('terms_max_cap');
  });

  it('a failed stamp never fails the ingest; the purchase keeps the live terms', async () => {
    fee = null;
    await expect(service.upsertConversion(providerRow())).resolves.toBeTruthy();
    expect(stored).not.toHaveProperty('terms_fee_percent');
  });
});
