import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { INVOLVE_CAMPAIGN_SOURCE } from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from './schemas/involve-shop.schema';
import type { InvolveXtraPort } from './involve-xtra.port';

/**
 * The contract every `InvolveXtraPort` adapter keeps (#6398 Part 8).
 */

export type InvolveXtraStoreFault =
  | 'fee-read'
  | 'shop-count'
  | 'shop-find'
  | 'campaign-count'
  | 'campaign-find'
  | 'shop-upsert'
  | 'shop-soft-delete'
  | 'campaign-upsert'
  | 'campaign-soft-delete'
  | 'offer-read';

export interface InvolveXtraContractHarness {
  port(): InvolveXtraPort;
  reset(): Promise<void>;
  seedShop(doc: Record<string, unknown>): Promise<void>;
  seedCampaign(doc: Record<string, unknown>): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedFee(doc: Record<string, unknown>): Promise<void>;
  shops(): Promise<Record<string, unknown>[]>;
  campaigns(): Promise<Record<string, unknown>[]>;
  offers(): Promise<Record<string, unknown>[]>;
  broken(fault: InvolveXtraStoreFault): InvolveXtraPort;
  absentFeePort(): InvolveXtraPort;
}

const NOW = new Date('2026-11-15T05:00:00.000Z');
const SHOP_A = '65e000000000000000000001';
const SHOP_DECOY = '65e000000000000000000002';
const SHOP_OTHER_SOURCE = '65e000000000000000000003';
const CAMPAIGN_A = '65f000000000000000000001';
const CAMPAIGN_DECOY = '65f000000000000000000002';
const OFFER_A = '65c000000000000000000001';
const OFFER_DECOY = '65c000000000000000000002';

function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__v') continue;
      out[key] = plain(item);
    }
    return out;
  }
  return value;
}

async function shopShot(
  h: InvolveXtraContractHarness,
  id: string,
): Promise<unknown> {
  const rows = await h.shops();
  return plain(rows.find((row) => String(row._id) === id));
}

export function describeInvolveXtraPortContract(
  name: string,
  harness: () => InvolveXtraContractHarness,
): void {
  describe(`InvolveXtraPort contract: ${name}`, () => {
    let h: InvolveXtraContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads Fee Structure system percent from the fee row', async () => {
      await h.seedFee({ system: 12.5 });
      await expect(h.port().readSystemFeePercent()).resolves.toBe(12.5);
    });

    it('reads undefined when FeeRate is not registered on the adapter', async () => {
      await expect(h.absentFeePort().readSystemFeePercent()).resolves.toBe(
        undefined,
      );
    });

    it('counts and pages shops on the servable filter and leaves a decoy row out', async () => {
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 9001,
        shopName: 'Decoy inactive',
        country: 'Thailand',
        active: false,
        cashbackRate: 0.1,
        periodEnd: null,
      });
      await h.seedShop({
        _id: SHOP_A,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 9002,
        shopName: 'Live shop',
        country: 'Thailand',
        active: true,
        cashbackRate: 0.2,
        periodEnd: null,
      });
      await h.seedShop({
        _id: SHOP_OTHER_SOURCE,
        source: 'other_source',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 9002,
        shopName: 'Wrong source twin',
        country: 'Thailand',
        active: true,
        cashbackRate: 0.3,
        periodEnd: null,
      });
      const filter = {
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        active: true,
        country: /^Thailand$/i,
      };
      await expect(h.port().countShops(filter)).resolves.toBe(1);
      const rows = await h
        .port()
        .findShops(
          filter,
          'shopId shopName cashbackRate',
          { cashbackRate: -1, _id: 1 },
          0,
          10,
        );
      expectPlainRow(rows);
      expect(rows).toHaveLength(1);
      expect(rows[0].shopId).toBe(9002);
      expect(await shopShot(h, SHOP_DECOY)).toEqual(
        await shopShot(h, SHOP_DECOY),
      );
    });

    it('findShopsUnpaged returns only matching shop ids', async () => {
      await h.seedShop({
        _id: SHOP_A,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 7001,
        shopName: 'A',
        active: true,
        country: 'Thailand',
        periodEnd: null,
      });
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 7002,
        shopName: 'B',
        active: true,
        country: 'Vietnam',
        periodEnd: null,
      });
      const rows = await h
        .port()
        .findShopsUnpaged(
          { shopId: { $in: [7001, 7002] }, active: true },
          'shopId country',
        );
      expectPlainRow(rows);
      expect(rows.map((row) => row.shopId).sort()).toEqual([7001, 7002]);
    });

    it('counts and pages campaigns for one market exactly', async () => {
      await h.seedCampaign({
        _id: CAMPAIGN_DECOY,
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 801,
        country: 'Vietnam',
        active: true,
        dateEnd: null,
        campaignName: 'VN',
      });
      await h.seedCampaign({
        _id: CAMPAIGN_A,
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 802,
        country: 'Thailand',
        active: true,
        dateEnd: null,
        campaignName: 'TH',
      });
      const filter = {
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: 'Thailand',
        active: true,
      };
      await expect(h.port().countCampaigns(filter)).resolves.toBe(1);
      const rows = await h
        .port()
        .findCampaigns(
          filter,
          'campaignBannerId country',
          { dateEnd: -1 },
          0,
          5,
        );
      expectPlainRow(rows);
      expect(rows).toEqual([
        expect.objectContaining({ campaignBannerId: 802, country: 'Thailand' }),
      ]);
    });

    it('upserts one shop row and does not touch a decoy with another shopId', async () => {
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 5001,
        shopName: 'Still',
        active: true,
        cashbackRate: 0.01,
      });
      const decoyBefore = await shopShot(h, SHOP_DECOY);
      await h.port().upsertShop(
        { source: INVOLVE_SHOP_SOURCE, shopId: 5002 },
        {
          $set: {
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 5002,
            shopName: 'Upserted',
            active: true,
            syncedAt: NOW,
          },
        },
        true,
      );
      const live = (await h.shops()).find((row) => row.shopId === 5002);
      expect(live?.shopName).toBe('Upserted');
      expect(await shopShot(h, SHOP_DECOY)).toEqual(decoyBefore);
    });

    it('soft-deletes only active shops missing from the seen list', async () => {
      await h.seedShop({
        _id: SHOP_A,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 4001,
        active: true,
      });
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 4002,
        active: true,
      });
      await h.seedShop({
        _id: SHOP_OTHER_SOURCE,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 4003,
        active: false,
      });
      const modified = await h.port().softDeleteShops(
        {
          source: INVOLVE_SHOP_SOURCE,
          shopId: { $nin: [4001] },
          active: true,
        },
        { $set: { active: false, syncedAt: NOW } },
      );
      expect(modified).toBe(1);
      const rows = await h.shops();
      expect(rows.find((row) => String(row._id) === SHOP_DECOY)?.active).toBe(
        false,
      );
      expect(rows.find((row) => String(row._id) === SHOP_A)?.active).toBe(true);
    });

    it('upserts one campaign and leaves a decoy campaignBannerId', async () => {
      await h.seedCampaign({
        _id: CAMPAIGN_DECOY,
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 301,
        campaignName: 'Old',
        active: true,
      });
      const before = await h.campaigns();
      await h.port().upsertCampaign(
        { source: INVOLVE_CAMPAIGN_SOURCE, campaignBannerId: 302 },
        {
          $set: {
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 302,
            campaignName: 'New',
            active: true,
            syncedAt: NOW,
          },
        },
        true,
      );
      const rows = await h.campaigns();
      expect(
        rows.find((row) => row.campaignBannerId === 302)?.campaignName,
      ).toBe('New');
      expect(
        rows.find((row) => String(row._id) === CAMPAIGN_DECOY)?.campaignName,
      ).toBe(
        before.find((row) => String(row._id) === CAMPAIGN_DECOY)?.campaignName,
      );
    });

    it('soft-deletes missing active campaigns only', async () => {
      await h.seedCampaign({
        _id: CAMPAIGN_A,
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 601,
        active: true,
      });
      await h.seedCampaign({
        _id: CAMPAIGN_DECOY,
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 602,
        active: true,
      });
      const modified = await h.port().softDeleteCampaigns(
        {
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: { $nin: [601] },
          active: true,
        },
        { $set: { active: false, syncedAt: NOW } },
      );
      expect(modified).toBe(1);
      expect(
        (await h.campaigns()).find((row) => String(row._id) === CAMPAIGN_DECOY)
          ?.active,
      ).toBe(false);
    });

    it('resolves an offer ObjectId by display name and ignores a decoy name', async () => {
      await h.seedOffer({
        _id: OFFER_DECOY,
        offer_name: 'Other',
        offer_name_display: 'Other display',
      });
      await h.seedOffer({
        _id: OFFER_A,
        offer_name: 'Shopee Thailand',
        offer_name_display: 'Shopee TH',
      });
      const hex = await h.port().resolveOfferObjectId({
        $or: [
          { offer_name: 'Shopee Thailand' },
          { offer_name_display: 'Shopee Thailand' },
        ],
      });
      expect(hex).toBe(OFFER_A);
      await expect(
        h.port().resolveOfferObjectId({
          $or: [{ offer_name: 'Missing' }, { offer_name_display: 'Missing' }],
        }),
      ).resolves.toBeNull();
    });

    it('throws from every method when the store fails', async () => {
      const faults: InvolveXtraStoreFault[] = [
        'fee-read',
        'shop-count',
        'shop-find',
        'campaign-count',
        'campaign-find',
        'shop-upsert',
        'shop-soft-delete',
        'campaign-upsert',
        'campaign-soft-delete',
        'offer-read',
      ];
      for (const fault of faults) {
        const port = h.broken(fault);
        if (fault === 'fee-read') {
          await expect(port.readSystemFeePercent()).rejects.toThrow();
          continue;
        }
        if (fault === 'shop-count') {
          await expect(port.countShops({})).rejects.toThrow();
          continue;
        }
        if (fault === 'shop-find') {
          await expect(
            port.findShops({}, 'shopId', {}, 0, 1),
          ).rejects.toThrow();
          await expect(port.findShopsUnpaged({}, 'shopId')).rejects.toThrow();
          continue;
        }
        if (fault === 'campaign-count') {
          await expect(port.countCampaigns({})).rejects.toThrow();
          continue;
        }
        if (fault === 'campaign-find') {
          await expect(
            port.findCampaigns({}, 'campaignBannerId', {}, 0, 1),
          ).rejects.toThrow();
          continue;
        }
        if (fault === 'shop-upsert') {
          await expect(
            port.upsertShop({}, { $set: {} }, true),
          ).rejects.toThrow();
          continue;
        }
        if (fault === 'shop-soft-delete') {
          await expect(
            port.softDeleteShops({}, { $set: {} }),
          ).rejects.toThrow();
          continue;
        }
        if (fault === 'campaign-upsert') {
          await expect(
            port.upsertCampaign({}, { $set: {} }, true),
          ).rejects.toThrow();
          continue;
        }
        if (fault === 'campaign-soft-delete') {
          await expect(
            port.softDeleteCampaigns({}, { $set: {} }),
          ).rejects.toThrow();
          continue;
        }
        await expect(
          port.resolveOfferObjectId({ offer_name: 'x' }),
        ).rejects.toThrow();
      }
    });

    it('mutant: dropping active from shop filter would return the inactive decoy', async () => {
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 1,
        active: false,
        country: 'Thailand',
        periodEnd: null,
      });
      await h.seedShop({
        _id: SHOP_A,
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopId: 2,
        active: true,
        country: 'Thailand',
        periodEnd: null,
      });
      const filter = {
        source: INVOLVE_SHOP_SOURCE,
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        active: true,
        country: /^Thailand$/i,
      };
      expect(await h.port().countShops(filter)).toBe(1);
      const { active: _ignored, ...mutant } = filter;
      expect(await h.port().countShops(mutant)).toBeGreaterThan(1);
    });

    it('mutant: wrong source on shop upsert leaves decoy row unchanged', async () => {
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 42,
        active: true,
      });
      const before = await shopShot(h, SHOP_DECOY);
      await h
        .port()
        .upsertShop(
          { source: 'other', shopId: 42 },
          { $set: { active: false } },
          true,
        );
      expect(await shopShot(h, SHOP_DECOY)).toEqual(before);
    });

    it('mutant: softDeleteShops without $nin would deactivate every active shop', async () => {
      await h.seedShop({
        _id: SHOP_A,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 1,
        active: true,
      });
      await h.seedShop({
        _id: SHOP_DECOY,
        source: INVOLVE_SHOP_SOURCE,
        shopId: 2,
        active: true,
      });
      const seen = [1];
      await h.port().softDeleteShops(
        {
          source: INVOLVE_SHOP_SOURCE,
          shopId: { $nin: seen },
          active: true,
        },
        { $set: { active: false } },
      );
      expect(
        (await h.shops()).find((row) => String(row._id) === SHOP_A)?.active,
      ).toBe(true);
      const mutantFilter = {
        source: INVOLVE_SHOP_SOURCE,
        active: true,
      };
      await h.port().softDeleteShops(mutantFilter, { $set: { active: false } });
      expect(
        (await h.shops()).find((row) => String(row._id) === SHOP_A)?.active,
      ).toBe(false);
      await h.reset();
    });

    it('mutant: resolveOfferObjectId needs the $or branch for display-only names', async () => {
      await h.seedOffer({
        _id: OFFER_A,
        offer_name: 'Hidden canonical',
        offer_name_display: 'Shopee Thailand',
      });
      const both = await h.port().resolveOfferObjectId({
        $or: [
          { offer_name: 'Shopee Thailand' },
          { offer_name_display: 'Shopee Thailand' },
        ],
      });
      expect(both).toBe(OFFER_A);
      const mutant = await h.port().resolveOfferObjectId({
        offer_name: 'Shopee Thailand',
      });
      expect(mutant).toBeNull();
    });

    it('mutant: absent fee port answers undefined not a thrown read', async () => {
      await expect(h.absentFeePort().readSystemFeePercent()).resolves.toBe(
        undefined,
      );
    });

    it('mutant: exact country match must not return another market campaign', async () => {
      await h.seedCampaign({
        _id: CAMPAIGN_DECOY,
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: 'Vietnam',
        active: true,
        campaignBannerId: 1,
      });
      await h.seedCampaign({
        _id: CAMPAIGN_A,
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: 'Thailand',
        active: true,
        campaignBannerId: 2,
      });
      const rows = await h.port().findCampaigns(
        {
          source: INVOLVE_CAMPAIGN_SOURCE,
          country: 'Thailand',
          active: true,
        },
        'country campaignBannerId',
        { dateEnd: -1 },
        0,
        10,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].country).toBe('Thailand');
    });
  });
}
