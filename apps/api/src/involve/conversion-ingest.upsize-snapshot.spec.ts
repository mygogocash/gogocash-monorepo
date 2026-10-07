import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { ConversionIngestService } from './conversion-ingest.service';
import { Deeplink } from './schemas/deeplink.schema';

/*
 * #2845: every conversion write goes through `upsertConversion`, which saves
 * the upsize Max cap decision on the stored row once, after the write.
 */

const INSIDE = '2026-10-11T05:00:00.000Z'; // 11 Oct 12:00 Bangkok
const EVENT_OFFER = {
  offer_id: 42,
  source: 'involve',
  max_cap: 200,
  upsize_max_cap: 500,
  upsize_start_date: '2026-10-10',
  upsize_end_date: '2026-10-12',
  upsize_start_time: '09:00',
  upsize_end_time: '18:00',
};

describe('ConversionIngestService upsize snapshot (#2845)', () => {
  const previousEnv = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
  let service: ConversionIngestService;
  let stored: Record<string, unknown> | null;
  let conversionModel: {
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let offerModel: { find: jest.Mock; findOne: jest.Mock };

  beforeEach(async () => {
    stored = null;
    conversionModel = {
      findOneAndUpdate: jest.fn(async (_filter, update) => {
        stored = { _id: 'row-1', ...(update as Record<string, unknown>) };
        return stored;
      }),
      findOne: jest.fn(() => ({
        lean: async () => (stored ? { ...stored } : null),
      })),
      updateOne: jest.fn(async (filter: Record<string, unknown>, update) => {
        if (!stored) return { modifiedCount: 0 };
        // #3106 purchase-terms stamp (write-once; independent of upsize).
        if (
          (filter as { terms_fee_percent?: { $exists?: boolean } })
            .terms_fee_percent?.$exists === false
        ) {
          if (stored.terms_fee_percent !== undefined) {
            return { modifiedCount: 0 };
          }
          Object.assign(stored, (update as { $set: object }).$set);
          return { modifiedCount: 1 };
        }
        // #2845 upsize stamp.
        if (
          (filter as { upsize_window_matched?: { $exists?: boolean } })
            .upsize_window_matched?.$exists === false
        ) {
          if (stored.upsize_window_matched !== undefined) {
            return { modifiedCount: 0 };
          }
          Object.assign(stored, (update as { $set: object }).$set);
          return { modifiedCount: 1 };
        }
        return { modifiedCount: 0 };
      }),
    };
    offerModel = {
      find: jest.fn(() => ({ lean: async () => [{ ...EVENT_OFFER }] })),
      findOne: jest.fn(() => ({
        select: () => ({ lean: async () => null }),
        lean: async () => null,
      })),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ConversionIngestService,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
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
  });

  afterEach(() => {
    if (previousEnv === undefined) {
      delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    } else {
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = previousEnv;
    }
    jest.restoreAllMocks();
  });

  const providerRow = (overrides: Record<string, unknown> = {}) => ({
    conversion_id: 555,
    offer_id: 42,
    merchant_id: 77,
    offer_name: 'Shop',
    currency: 'THB',
    payout: 1000,
    conversion_status: 'pending',
    datetime_conversion: new Date(INSIDE),
    ...overrides,
  });

  it('saves the decision after the write, and a feed cannot set it', async () => {
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
    await service.upsertConversion(
      providerRow({
        upsize_window_matched: true,
        upsize_max_cap_snapshot: 99_999,
        upsize_snapshot_at: new Date(0),
      }),
    );
    const written = conversionModel.findOneAndUpdate.mock.calls[0][1];
    expect(written).not.toHaveProperty('upsize_window_matched');
    expect(written).not.toHaveProperty('upsize_max_cap_snapshot');
    expect(written).not.toHaveProperty('upsize_snapshot_at');
    expect(stored).toMatchObject({
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
    });
  });

  it('re-ingesting the same conversion after the offer changed keeps the first snapshot', async () => {
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
    await service.upsertConversion(providerRow());
    const first = { ...stored };
    offerModel.find.mockImplementation(() => ({
      lean: async () => [{ ...EVENT_OFFER, upsize_max_cap: 50 }],
    }));
    conversionModel.findOneAndUpdate.mockImplementation(async (_f, update) => {
      // The provider re-send $sets its own fields; ours are left alone.
      Object.assign(stored!, update);
      return stored;
    });
    await service.upsertConversion(
      providerRow({ conversion_status: 'approved' }),
    );
    expect(stored).toMatchObject({
      conversion_status: 'approved',
      upsize_window_matched: first.upsize_window_matched,
      upsize_max_cap_snapshot: 500,
      upsize_snapshot_at: first.upsize_snapshot_at,
      terms_fee_percent: first.terms_fee_percent,
    });
    // First ingest: upsize stamp + #3106 terms stamp. Re-ingest is write-once.
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(2);
  });

  it('does nothing extra while UPSIZE_MAX_CAP_ENFORCE_FROM is unset', async () => {
    delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    await service.upsertConversion(providerRow());
    // Upsize stays off; #3106 still stamps purchase terms once.
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        terms_fee_percent: { $exists: false },
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          terms_fee_percent: expect.any(Number),
        }),
      }),
    );
    expect(stored).not.toHaveProperty('upsize_window_matched');
    expect(stored).toMatchObject({
      terms_fee_percent: expect.any(Number),
    });
  });

  it('a failed snapshot never fails the ingest; the row falls back to the live offer', async () => {
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    offerModel.find.mockImplementation(() => ({
      lean: async () => {
        throw new TypeError('socket closed by 10.0.0.9');
      },
    }));
    await expect(
      service.upsertConversion(providerRow()),
    ).resolves.not.toBeNull();
    expect(stored).not.toHaveProperty('upsize_window_matched');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('upsize_snapshot_failed conversion_id=555'),
    );
    expect(warn.mock.calls[0][0]).not.toContain('10.0.0.9');
  });
});
