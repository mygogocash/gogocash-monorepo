import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { ConversionIngestService } from './conversion-ingest.service';
import { CONVERSION_INGEST_PORT_PROVIDER } from './conversion-ingest.mongo.adapter';
import { Deeplink } from './schemas/deeplink.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';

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
      // The stored-row read chains select (findPostbackPredecessor, #3114).
      findOne: jest.fn(() => ({
        select: () => ({
          lean: async () => (stored ? { ...stored } : null),
        }),
        lean: async () => (stored ? { ...stored } : null),
      })),
      updateOne: jest.fn(async (filter: Record<string, unknown>, update) => {
        if (!stored || stored.upsize_window_matched !== undefined) {
          return { modifiedCount: 0 };
        }
        expect(filter).toEqual({
          _id: 'row-1',
          upsize_window_matched: { $exists: false },
        });
        Object.assign(stored, (update as { $set: object }).$set);
        return { modifiedCount: 1 };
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
    });
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('does nothing extra while UPSIZE_MAX_CAP_ENFORCE_FROM is unset', async () => {
    delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    await service.upsertConversion(providerRow());
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(offerModel.find).not.toHaveBeenCalled();
    expect(stored).not.toHaveProperty('upsize_window_matched');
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
