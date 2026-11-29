import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import axios from 'axios';

import {
  CommissionsXtraSyncService,
  resolveXtraMarketCountries,
} from './commissions-xtra-sync.service';

describe('resolveXtraMarketCountries', () => {
  it('defaults to Thailand and canonicalises configured markets', () => {
    expect(resolveXtraMarketCountries({} as NodeJS.ProcessEnv)).toEqual([
      'Thailand',
    ]);
    expect(
      resolveXtraMarketCountries({
        INVOLVE_XTRA_MARKETS: ' th, vn ,VN,PH ',
      } as NodeJS.ProcessEnv),
    ).toEqual(['Thailand', 'Vietnam', 'Philippines']);
  });

  it('drops unknown codes with a warning and never returns empty', () => {
    const warnings: string[] = [];
    expect(
      resolveXtraMarketCountries(
        { INVOLVE_XTRA_MARKETS: 'XX,,SEA' } as NodeJS.ProcessEnv,
        (message) => warnings.push(message),
      ),
    ).toEqual(['Thailand']);
    expect(warnings).toHaveLength(2);
  });
});

jest.mock('axios');
const mockedPost = axios.post as jest.Mock;

const SHOPEEXTRA_FIXTURE = JSON.parse(
  readFileSync(
    join(__dirname, '__fixtures__', 'shopeextra-th.sample.json'),
    'utf8',
  ),
);

function makeService(
  overrides: {
    offerFindResult?: { _id: string } | null;
  } = {},
) {
  const shopModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 2 }),
  };
  const campaignModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => overrides.offerFindResult ?? null,
        }),
      }),
    }),
  };
  const store = {
    readSystemFeePercent: jest.fn(),
    countShops: jest.fn(),
    findShops: jest.fn(),
    findShopsUnpaged: jest.fn(),
    countCampaigns: jest.fn(),
    findCampaigns: jest.fn(),
    upsertShop: jest.fn(async (filter, update, upsert) => {
      await shopModel.updateOne(filter, update, { upsert });
    }),
    softDeleteShops: jest.fn(async (filter, update) => {
      const res = await shopModel.updateMany(filter, update);
      return res.modifiedCount ?? 0;
    }),
    upsertCampaign: jest.fn(async (filter, update, upsert) => {
      await campaignModel.updateOne(filter, update, { upsert });
    }),
    softDeleteCampaigns: jest.fn(async (filter, update) => {
      const res = await campaignModel.updateMany(filter, update);
      return res.modifiedCount ?? 0;
    }),
    resolveOfferObjectId: jest.fn(async (filter) => {
      const row = await offerModel.findOne(filter).select('_id').lean().exec();
      return row?._id != null ? String(row._id) : null;
    }),
  };
  const involve = {
    getAccessToken: jest.fn().mockResolvedValue('token-1'),
    signIn: jest.fn().mockResolvedValue({ data: { token: 'token-2' } }),
  };
  const analytics = { capture: jest.fn().mockResolvedValue(undefined) };
  const service = new CommissionsXtraSyncService(
    store as never,
    involve as never,
    analytics as never,
  );
  return { service, shopModel, campaignModel, offerModel, involve, analytics };
}

describe('CommissionsXtraSyncService.syncShopeeXtra', () => {
  beforeEach(() => mockedPost.mockReset());

  it('upserts valid rows, skips malformed, and soft-deletes the rest', async () => {
    mockedPost.mockResolvedValue({ data: SHOPEEXTRA_FIXTURE });
    const { service, shopModel } = makeService();

    const summary = await service.syncShopeeXtra();

    // Fixture has 3 rows; one has an empty commission_rate (skipped).
    expect(summary.fetched).toBe(3);
    expect(summary.upserted).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(shopModel.updateOne).toHaveBeenCalledTimes(2);
    // Every upsert marks the row active with a fresh syncedAt.
    const firstSet = shopModel.updateOne.mock.calls[0][1].$set;
    expect(firstSet.active).toBe(true);
    expect(firstSet.shopId).toBe(1001);
    expect(firstSet.cashbackRate).toBe(0.015);
    // Empty-guard NOT triggered (rows present) → soft-delete sweep runs.
    expect(shopModel.updateMany).toHaveBeenCalledTimes(1);
    const sweepFilter = shopModel.updateMany.mock.calls[0][0];
    expect(sweepFilter.shopId.$nin).toEqual([1001, 1002]);
    expect(summary.softDeleted).toBe(2);
  });

  it('resolves offerId when a parent Offer matches', async () => {
    mockedPost.mockResolvedValue({ data: SHOPEEXTRA_FIXTURE });
    const offerId = '65c000000000000000000099';
    const { service, shopModel, offerModel } = makeService({
      offerFindResult: { _id: offerId },
    });

    await service.syncShopeeXtra();

    expect(offerModel.findOne).toHaveBeenCalled();
    expect(String(shopModel.updateOne.mock.calls[0][1].$set.offerId)).toBe(
      offerId,
    );
  });

  it('does NOT run the soft-delete sweep on an empty feed (empty-guard REQ-SYNC-4)', async () => {
    mockedPost.mockResolvedValue({
      data: { status: 'success', data: { count: 0, nextPage: null, data: [] } },
    });
    const { service, shopModel } = makeService();

    const summary = await service.syncShopeeXtra();

    expect(summary.fetched).toBe(0);
    expect(summary.upserted).toBe(0);
    expect(shopModel.updateOne).not.toHaveBeenCalled();
    expect(shopModel.updateMany).not.toHaveBeenCalled();
    expect(summary.softDeleted).toBe(0);
  });

  it('re-authenticates once on a 401 then retries', async () => {
    mockedPost
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce({ data: SHOPEEXTRA_FIXTURE });
    const { service, involve } = makeService();

    const summary = await service.syncShopeeXtra();

    expect(involve.signIn).toHaveBeenCalledTimes(1);
    expect(summary.upserted).toBe(2);
  });
});

// #1912 item 2 — the campaign feed is pulled once per configured market and all
// markets land in ONE collection. Without the requested market stamped on each
// row, a VN voucher is indistinguishable from a TH one downstream.
describe('CommissionsXtraSyncService.syncCampaigns market dimension', () => {
  const ORIGINAL_MARKETS = process.env.INVOLVE_XTRA_MARKETS;

  beforeEach(() => mockedPost.mockReset());
  afterEach(() => {
    if (ORIGINAL_MARKETS === undefined) delete process.env.INVOLVE_XTRA_MARKETS;
    else process.env.INVOLVE_XTRA_MARKETS = ORIGINAL_MARKETS;
  });

  it('stamps each upserted campaign with the market it was pulled for', async () => {
    process.env.INVOLVE_XTRA_MARKETS = 'TH,VN';
    // The provider row carries no country — only the request filter does.
    mockedPost.mockImplementation(
      (_url: string, body: { filters?: { country?: string } }) => {
        const country = body?.filters?.country;
        return Promise.resolve({
          data: {
            status: 'success',
            data: {
              count: 1,
              nextPage: null,
              data: [
                {
                  campaign_banner_id: country === 'Vietnam' ? 77 : 55,
                  offer_name: `Shopee ${country}`,
                  voucher_code: 'SAVE20',
                  tracking_link: 'https://invl.me/deal',
                },
              ],
            },
          },
        });
      },
    );
    const { service, campaignModel } = makeService();

    const summary = await service.syncCampaigns();

    expect(summary.upserted).toBe(2);
    const written = campaignModel.updateOne.mock.calls.map(
      (call: unknown[]) =>
        (call[1] as { $set: Record<string, unknown> }).$set.country,
    );
    expect(written).toEqual(['Thailand', 'Vietnam']);
  });
});
