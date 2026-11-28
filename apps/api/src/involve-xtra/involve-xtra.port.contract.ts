import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  buildXtraCampaignSweepFilter,
  buildXtraCampaignUpsertFilter,
  buildXtraOfferResolveFilter,
  buildXtraShopSweepFilter,
  buildXtraShopUpsertFilter,
} from './commissions-xtra-sync.service';
import {
  PUBLIC_CAMPAIGN_FIELDS,
  PUBLIC_SHOP_FIELDS,
  XTRA_SHOP_COVERAGE_FIELDS,
  buildXtraDealFilter,
  buildXtraShopByIdsFilter,
  buildXtraShopFilter,
  buildXtraShopSort,
} from './explore.service';
import type { InvolveXtraPort } from './involve-xtra.port';
import { INVOLVE_CAMPAIGN_SOURCE } from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from './schemas/involve-shop.schema';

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

function idFor(prefix: '65e' | '65f' | '65c', n: number): string {
  return `${prefix}${String(n).padStart(21, '0')}`;
}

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

async function campaignShot(
  h: InvolveXtraContractHarness,
  id: string,
): Promise<unknown> {
  const rows = await h.campaigns();
  return plain(rows.find((row) => String(row._id) === id));
}

function expectNoSecretFields(
  rows: Record<string, unknown>[],
  excluded: readonly string[],
): void {
  for (const row of rows) {
    for (const field of excluded) {
      expect(row).not.toHaveProperty(field);
    }
  }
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

    describe('readSystemFeePercent', () => {
      it('reads Fee Structure system percent from the fee row', async () => {
        await h.seedFee({ system: 12.5 });
        await expect(h.port().readSystemFeePercent()).resolves.toBe(12.5);
      });

      it('returns undefined when the fee collection is empty', async () => {
        await expect(h.port().readSystemFeePercent()).resolves.toBe(undefined);
      });

      it('returns undefined when the fee row lacks system', async () => {
        await h.seedFee({ store: 10 });
        await expect(h.port().readSystemFeePercent()).resolves.toBe(undefined);
      });

      it('reads undefined when FeeRate is not registered on the adapter', async () => {
        await h.seedFee({ system: 12.5 });
        await expect(h.absentFeePort().readSystemFeePercent()).resolves.toBe(
          undefined,
        );
      });
    });

    describe('countShops and findShops', () => {
      it('filters decoys before targets, enforces sort/skip/limit, null/missing lowest order, and public projection', async () => {
        // Decoys stored before targets for every predicate and widening.
        const decoys: Array<Record<string, unknown>> = [
          {
            _id: idFor('65e', 1),
            source: 'other_source',
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8001,
            shopName: 'Wrong source',
            country: 'Thailand',
            active: true,
            cashbackRate: 0.99,
            periodEnd: null,
            syncedAt: NOW,
            trackingLink: 'https://secret.example/d1',
          },
          {
            _id: idFor('65e', 2),
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8002,
            shopName: 'Missing source',
            country: 'Thailand',
            active: true,
            cashbackRate: 0.98,
            periodEnd: null,
            syncedAt: NOW,
            trackingLink: 'https://secret.example/d2',
          },
          {
            _id: idFor('65e', 3),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: 'lazada',
            shopId: 8003,
            shopName: 'Wrong marketplace',
            country: 'Thailand',
            active: true,
            cashbackRate: 0.97,
            periodEnd: null,
            syncedAt: NOW,
          },
          {
            _id: idFor('65e', 4),
            source: INVOLVE_SHOP_SOURCE,
            shopId: 8004,
            shopName: 'Missing marketplace',
            country: 'Thailand',
            active: true,
            cashbackRate: 0.96,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 5),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8005,
            shopName: 'Wrong country Vietnam',
            country: 'Vietnam',
            active: true,
            cashbackRate: 0.95,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 6),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8006,
            shopName: 'Missing country',
            active: true,
            cashbackRate: 0.94,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 7),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8007,
            shopName: 'Inactive dated',
            country: 'Thailand',
            active: false,
            cashbackRate: 0.93,
            periodEnd: new Date(NOW.getTime() + 60_000),
          },
          {
            _id: idFor('65e', 8),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8008,
            shopName: 'Inactive null periodEnd',
            country: 'Thailand',
            active: false,
            cashbackRate: 0.92,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 9),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8009,
            shopName: 'Inactive missing periodEnd',
            country: 'Thailand',
            active: false,
            cashbackRate: 0.91,
          },
          {
            _id: idFor('65e', 10),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8010,
            shopName: 'Missing active',
            country: 'Thailand',
            cashbackRate: 0.9,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 11),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8011,
            shopName: 'Expired 1ms',
            country: 'Thailand',
            active: true,
            cashbackRate: 0.89,
            periodEnd: new Date(NOW.getTime() - 1),
          },
          {
            _id: idFor('65e', 12),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8012,
            shopName: 'Lookalike country Thailandia',
            country: 'Thailandia',
            active: true,
            cashbackRate: 0.88,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 13),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8013,
            shopName: 'Lookalike country Netherlands',
            country: 'Netherlands',
            active: true,
            cashbackRate: 0.87,
            periodEnd: null,
          },
          {
            _id: idFor('65e', 14),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 8014,
            shopName: 'Lookalike country South',
            country: 'South',
            active: true,
            cashbackRate: 0.86,
            periodEnd: null,
          },
        ];
        for (const decoy of decoys) await h.seedShop(decoy);
        const decoyBefore = await shopShot(h, idFor('65e', 7));

        // 4 live targets (> limit 2) covering periodEnd = now, future, null, missing,
        // and syncedAt dated, null, missing (higher _id for dated rows so sort order
        // is proven over _id).
        await h.seedShop({
          _id: idFor('65e', 21),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 9013,
          shopName: 'Missing syncedAt and periodEnd',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.1,
          trackingLink: 'https://secret.example/raw-1',
          sourceHash: 'hash-1',
          commissionRateRaw: '0.1',
        });
        await h.seedShop({
          _id: idFor('65e', 22),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 9014,
          shopName: 'Null syncedAt and periodEnd',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.2,
          periodEnd: null,
          syncedAt: null,
          trackingLink: 'https://secret.example/raw-2',
          sourceHash: 'hash-2',
          commissionRateRaw: '0.2',
        });
        await h.seedShop({
          _id: idFor('65e', 23),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 9012,
          shopName: 'Exact now periodEnd',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.4,
          periodEnd: new Date(NOW.getTime()),
          syncedAt: new Date('2026-11-15T04:00:00.000Z'),
          trackingLink: 'https://secret.example/raw-3',
          sourceHash: 'hash-3',
          commissionRateRaw: '0.4',
        });
        await h.seedShop({
          _id: idFor('65e', 24),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 9011,
          shopName: 'Future periodEnd',
          country: 'TH',
          active: true,
          cashbackRate: 0.3,
          periodEnd: new Date(NOW.getTime() + 60_000),
          syncedAt: new Date('2026-11-15T05:00:00.000Z'),
          trackingLink: 'https://secret.example/raw-4',
          sourceHash: 'hash-4',
          commissionRateRaw: '0.3',
        });

        const filter = buildXtraShopFilter({}, NOW);
        await expect(h.port().countShops(filter)).resolves.toBe(4);

        const page1 = await h
          .port()
          .findShops(
            filter,
            PUBLIC_SHOP_FIELDS,
            buildXtraShopSort('highest_cashback'),
            0,
            2,
          );
        expectPlainRow(page1);
        expect(page1.map((row) => row.shopId)).toEqual([9012, 9011]);
        expectNoSecretFields(page1, [
          'trackingLink',
          'source',
          'sourceHash',
          'commissionRateRaw',
        ]);

        const page2 = await h
          .port()
          .findShops(
            filter,
            PUBLIC_SHOP_FIELDS,
            buildXtraShopSort('highest_cashback'),
            2,
            2,
          );
        expectPlainRow(page2);
        expect(page2.map((row) => row.shopId)).toEqual([9014, 9013]);
        expectNoSecretFields(page2, ['trackingLink', 'source']);

        const lowest = await h
          .port()
          .findShops(
            filter,
            PUBLIC_SHOP_FIELDS,
            buildXtraShopSort('lowest_cashback'),
            0,
            2,
          );
        expect(lowest.map((row) => row.shopId)).toEqual([9013, 9014]);

        // latest: dated rows descending first, then missing and null equal (tie-broken by _id: 1).
        const latest = await h
          .port()
          .findShops(
            filter,
            PUBLIC_SHOP_FIELDS,
            buildXtraShopSort('latest'),
            0,
            4,
          );
        expect(latest.map((row) => row.shopId)).toEqual([
          9011, 9012, 9013, 9014,
        ]);
        expect(await shopShot(h, idFor('65e', 7))).toEqual(decoyBefore);
      });

      it('applies shopType, cashbackMin, escaped search, offerId, exact shopId, and skip-less coverage', async () => {
        await h.seedShop({
          _id: idFor('65e', 31),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 2422274,
          shopName: 'Shop Axb',
          shopType: 'preferred',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.01,
          periodEnd: null,
          offerId: OFFER_DECOY,
          trackingLink: 'https://secret.example/low-id',
        });
        await h.seedShop({
          _id: idFor('65e', 32),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 2422276,
          shopName: 'Shop AB',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.02,
          periodEnd: null,
          trackingLink: 'https://secret.example/high-id-no-type-no-offer',
        });
        await h.seedShop({
          _id: idFor('65e', 33),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 2422275,
          shopName: 'Shop A.B + Plus',
          shopType: 'mall',
          country: 'Thailand',
          active: true,
          cashbackRate: 0.05,
          periodEnd: null,
          offerId: OFFER_A,
          trackingLink: 'https://secret.example/cov-high',
        });

        const expectShopCountAndPage = async (
          filter: Record<string, unknown>,
          expectedShopIds: number[],
        ): Promise<void> => {
          const [total, rows] = await Promise.all([
            h.port().countShops(filter),
            h
              .port()
              .findShops(
                filter,
                PUBLIC_SHOP_FIELDS,
                buildXtraShopSort(),
                0,
                10,
              ),
          ]);
          expect(total).toBe(expectedShopIds.length);
          expectPlainRow(rows);
          expect(rows.map((row) => row.shopId)).toEqual(expectedShopIds);
        };

        // shopType filter excludes missing shopType and preferred
        await expectShopCountAndPage(
          buildXtraShopFilter({ shopType: 'mall' }, NOW),
          [2422275],
        );

        // cashbackMin floor (0.02 / 0.7 = ~0.02857): 0.02 excluded, 0.05 kept
        await expectShopCountAndPage(
          buildXtraShopFilter({ cashbackMin: 0.02 }, NOW, 30),
          [2422275],
        );

        // Escaped search with '.' and '+' must not match 'Axb' or 'AB'
        await expectShopCountAndPage(
          buildXtraShopFilter({ search: 'A.B' }, NOW),
          [2422275],
        );

        await expectShopCountAndPage(
          buildXtraShopFilter({ search: 'A.B + Plus' }, NOW),
          [2422275],
        );

        // platformOfferId excludes missing offerId and other offerId
        await expectShopCountAndPage(
          buildXtraShopFilter({ platformOfferId: OFFER_A }, NOW),
          [2422275],
        );

        // exact shopId excludes both lower (2422274) and higher (2422276)
        await expectShopCountAndPage(
          buildXtraShopFilter({ shopId: 2422275 }, NOW),
          [2422275],
        );

        // Skip-less coverage read keeps trackingLink and excludes source
        const cov = await h
          .port()
          .findShops(
            buildXtraShopFilter({ shopId: 2422275, country: 'Thailand' }, NOW),
            XTRA_SHOP_COVERAGE_FIELDS,
            { cashbackRate: -1, _id: 1 },
            undefined,
            1,
          );
        expectPlainRow(cov);
        expect(cov).toHaveLength(1);
        expect(cov[0].shopId).toBe(2422275);
        expect(cov[0].trackingLink).toBe('https://secret.example/cov-high');
        expectNoSecretFields(cov, ['source']);
      });
    });

    describe('findShopsUnpaged', () => {
      it('returns only matching servable ids in $in and omits expired, inactive, lookalike, missing-field, outside-$in, and secret fields', async () => {
        const decoys: Array<Record<string, unknown>> = [
          {
            _id: idFor('65e', 41),
            source: 'other_source',
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7001,
            shopName: 'Wrong source',
            active: true,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7001-bad',
          },
          {
            _id: idFor('65e', 42),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7003,
            shopName: 'Outside $in',
            active: true,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7003',
          },
          {
            _id: idFor('65e', 43),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7004,
            shopName: 'Wrong country',
            active: true,
            country: 'Vietnam',
            periodEnd: null,
            trackingLink: 'https://secret.example/7004-vn',
          },
          {
            _id: idFor('65e', 44),
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7005,
            shopName: 'Missing source',
            active: true,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7005',
          },
          {
            _id: idFor('65e', 45),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: 'lazada',
            shopId: 7006,
            shopName: 'Wrong marketplace',
            active: true,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7006',
          },
          {
            _id: idFor('65e', 46),
            source: INVOLVE_SHOP_SOURCE,
            shopId: 7007,
            shopName: 'Missing marketplace',
            active: true,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7007',
          },
          {
            _id: idFor('65e', 47),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7008,
            shopName: 'Lookalike country Thailandia',
            active: true,
            country: 'Thailandia',
            periodEnd: null,
            trackingLink: 'https://secret.example/7008',
          },
          {
            _id: idFor('65e', 48),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7009,
            shopName: 'Lookalike country Netherlands',
            active: true,
            country: 'Netherlands',
            periodEnd: null,
            trackingLink: 'https://secret.example/7009',
          },
          {
            _id: idFor('65e', 49),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7010,
            shopName: 'Lookalike country South',
            active: true,
            country: 'South',
            periodEnd: null,
            trackingLink: 'https://secret.example/7010',
          },
          {
            _id: idFor('65e', 50),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7011,
            shopName: 'Missing country',
            active: true,
            periodEnd: null,
            trackingLink: 'https://secret.example/7011',
          },
          {
            _id: idFor('65e', 51),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7012,
            shopName: 'Inactive dated',
            active: false,
            country: 'Thailand',
            periodEnd: new Date(NOW.getTime() + 60_000),
            trackingLink: 'https://secret.example/7012',
          },
          {
            _id: idFor('65e', 52),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7013,
            shopName: 'Inactive null periodEnd',
            active: false,
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7013',
          },
          {
            _id: idFor('65e', 53),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7014,
            shopName: 'Inactive missing periodEnd',
            active: false,
            country: 'Thailand',
            trackingLink: 'https://secret.example/7014',
          },
          {
            _id: idFor('65e', 54),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7015,
            shopName: 'Missing active',
            country: 'Thailand',
            periodEnd: null,
            trackingLink: 'https://secret.example/7015',
          },
          {
            _id: idFor('65e', 55),
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 7016,
            shopName: 'Expired 1ms',
            active: true,
            country: 'Thailand',
            periodEnd: new Date(NOW.getTime() - 1),
            trackingLink: 'https://secret.example/7016',
          },
        ];
        for (const decoy of decoys) await h.seedShop(decoy);

        await h.seedShop({
          _id: idFor('65e', 56),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 7001,
          shopName: 'Target A null periodEnd',
          active: true,
          country: 'Thailand',
          periodEnd: null,
          trackingLink: 'https://secret.example/7001',
        });
        await h.seedShop({
          _id: idFor('65e', 57),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 7002,
          shopName: 'Target B future periodEnd',
          active: true,
          country: 'TH',
          periodEnd: new Date(NOW.getTime() + 1000),
          trackingLink: 'https://secret.example/7002',
        });
        await h.seedShop({
          _id: idFor('65e', 58),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 7017,
          shopName: 'Target C open-ended missing periodEnd',
          active: true,
          country: 'Thailand',
          trackingLink: 'https://secret.example/7017',
        });
        await h.seedShop({
          _id: idFor('65e', 59),
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 7018,
          shopName: 'Target D exact now periodEnd',
          active: true,
          country: 'Thailand',
          periodEnd: new Date(NOW.getTime()),
          trackingLink: 'https://secret.example/7018',
        });

        const rows = await h
          .port()
          .findShopsUnpaged(
            buildXtraShopByIdsFilter(
              [
                7001, 7002, 7004, 7005, 7006, 7007, 7008, 7009, 7010, 7011,
                7012, 7013, 7014, 7015, 7016, 7017, 7018,
              ],
              'Thailand',
              NOW,
            ),
            PUBLIC_SHOP_FIELDS,
          );
        expectPlainRow(rows);
        expect(
          rows.map((row) => row.shopId).sort((a, b) => Number(a) - Number(b)),
        ).toEqual([7001, 7002, 7017, 7018]);
        expectNoSecretFields(rows, ['trackingLink', 'source']);
      });
    });

    describe('countCampaigns and findCampaigns', () => {
      it('filters market and window decoys, enforces sort/skip/limit, null/missing lowest order, and omits trackingLink', async () => {
        const decoys: Array<Record<string, unknown>> = [
          {
            _id: idFor('65f', 1),
            source: 'other_source',
            campaignBannerId: 701,
            country: 'Thailand',
            active: true,
            dateEnd: new Date(NOW.getTime() + 999_000),
            trackingLink: 'https://secret.example/c1',
          },
          {
            _id: idFor('65f', 2),
            campaignBannerId: 702,
            country: 'Thailand',
            active: true,
            dateEnd: null,
            trackingLink: 'https://secret.example/c2',
          },
          {
            _id: idFor('65f', 3),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 703,
            country: 'Vietnam',
            active: true,
            dateEnd: null,
            trackingLink: 'https://secret.example/c3',
          },
          {
            _id: idFor('65f', 4),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 704,
            active: true,
            dateEnd: null,
            trackingLink: 'https://secret.example/c4',
          },
          {
            _id: idFor('65f', 5),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 705,
            country: 'Thailand',
            active: false,
            dateEnd: new Date(NOW.getTime() + 999_000),
          },
          {
            _id: idFor('65f', 6),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 706,
            country: 'Thailand',
            active: false,
            dateEnd: null,
          },
          {
            _id: idFor('65f', 7),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 707,
            country: 'Thailand',
            active: false,
          },
          {
            _id: idFor('65f', 8),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 708,
            country: 'Thailand',
            dateEnd: null,
          },
          {
            _id: idFor('65f', 9),
            source: INVOLVE_CAMPAIGN_SOURCE,
            campaignBannerId: 709,
            country: 'Thailand',
            active: true,
            dateEnd: new Date(NOW.getTime() - 1),
          },
        ];
        for (const decoy of decoys) await h.seedCampaign(decoy);

        // Seed 5 live deals (> limit 2): missing dateEnd, null dateEnd, exact NOW, +2d, +3d
        await h.seedCampaign({
          _id: idFor('65f', 21),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 801,
          country: 'Thailand',
          active: true,
          campaignName: 'Missing dateEnd',
          trackingLink: 'https://secret.example/live-1',
          sourceHash: 'chash-1',
        });
        await h.seedCampaign({
          _id: idFor('65f', 22),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 802,
          country: 'Thailand',
          active: true,
          dateEnd: null,
          campaignName: 'Null dateEnd',
          trackingLink: 'https://secret.example/live-2',
        });
        await h.seedCampaign({
          _id: idFor('65f', 23),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 803,
          country: 'Thailand',
          active: true,
          dateEnd: new Date(NOW.getTime()),
          campaignName: 'Exact now',
          trackingLink: 'https://secret.example/live-3',
        });
        await h.seedCampaign({
          _id: idFor('65f', 24),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 804,
          country: 'Thailand',
          active: true,
          dateEnd: new Date(NOW.getTime() + 2 * 86_400_000),
          campaignName: 'Mid date',
          trackingLink: 'https://secret.example/live-4',
        });
        await h.seedCampaign({
          _id: idFor('65f', 25),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 805,
          country: 'Thailand',
          active: true,
          dateEnd: new Date(NOW.getTime() + 3 * 86_400_000),
          campaignName: 'Latest date',
          trackingLink: 'https://secret.example/live-5',
        });

        const filter = buildXtraDealFilter({ country: 'TH' }, NOW)!;
        await expect(h.port().countCampaigns(filter)).resolves.toBe(5);

        const page1 = await h
          .port()
          .findCampaigns(filter, PUBLIC_CAMPAIGN_FIELDS, { dateEnd: -1 }, 0, 2);
        expectPlainRow(page1);
        expect(page1.map((row) => row.campaignBannerId)).toEqual([805, 804]);
        expectNoSecretFields(page1, ['trackingLink', 'source', 'sourceHash']);

        const page2 = await h
          .port()
          .findCampaigns(filter, PUBLIC_CAMPAIGN_FIELDS, { dateEnd: -1 }, 2, 2);
        expectPlainRow(page2);
        expect(page2).toHaveLength(2);
        expect(page2[0].campaignBannerId).toBe(803);
        expect([801, 802]).toContain(page2[1].campaignBannerId);
        expectNoSecretFields(page2, ['trackingLink', 'source']);

        const page3 = await h
          .port()
          .findCampaigns(filter, PUBLIC_CAMPAIGN_FIELDS, { dateEnd: -1 }, 4, 2);
        expect(page3).toHaveLength(1);
        expect([801, 802]).toContain(page3[0].campaignBannerId);
      });

      it('filters optional categoryKey and platformOfferId independently and skips wrong and missing-field decoys', async () => {
        await h.seedCampaign({
          _id: idFor('65f', 31),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 811,
          country: 'Thailand',
          active: true,
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 32),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 812,
          country: 'Thailand',
          active: true,
          categoryKey: 'electronics',
          offerId: OFFER_DECOY,
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 33),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 814,
          country: 'Thailand',
          active: true,
          categoryKey: 'fashion',
          offerId: OFFER_DECOY,
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 34),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 815,
          country: 'Thailand',
          active: true,
          categoryKey: 'electronics',
          offerId: OFFER_A,
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 35),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 816,
          country: 'Thailand',
          active: true,
          offerId: OFFER_A,
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 36),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 817,
          country: 'Thailand',
          active: true,
          categoryKey: 'fashion',
          dateEnd: null,
        });
        await h.seedCampaign({
          _id: idFor('65f', 37),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 813,
          country: 'Thailand',
          active: true,
          categoryKey: 'fashion',
          offerId: OFFER_A,
          dateEnd: null,
        });

        const expectDealCountAndPage = async (
          dealFilter: Record<string, unknown>,
          expectedBannerIds: number[],
        ): Promise<void> => {
          const [total, rows] = await Promise.all([
            h.port().countCampaigns(dealFilter),
            h
              .port()
              .findCampaigns(
                dealFilter,
                PUBLIC_CAMPAIGN_FIELDS,
                { dateEnd: -1 },
                0,
                10,
              ),
          ]);
          expect(total).toBe(expectedBannerIds.length);
          expectPlainRow(rows);
          expect(
            rows
              .map((row) => row.campaignBannerId)
              .sort((a, b) => Number(a) - Number(b)),
          ).toEqual(expectedBannerIds);
        };

        await expectDealCountAndPage(
          buildXtraDealFilter(
            { country: 'TH', category: 'fashion', platformOfferId: OFFER_A },
            NOW,
          )!,
          [813],
        );
        await expectDealCountAndPage(
          buildXtraDealFilter({ country: 'TH', category: 'fashion' }, NOW)!,
          [813, 814, 817],
        );
        await expectDealCountAndPage(
          buildXtraDealFilter(
            { country: 'TH', platformOfferId: OFFER_A },
            NOW,
          )!,
          [813, 815, 816],
        );
      });
    });

    describe('upsertShop and upsertCampaign', () => {
      it('upserts a new shop, updates a matched shop in place, and leaves decoys untouched', async () => {
        await h.seedShop({
          _id: SHOP_DECOY,
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 5001,
          shopName: 'Other shopId',
          active: true,
        });
        await h.seedShop({
          _id: SHOP_OTHER_SOURCE,
          source: 'other_source',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 5002,
          shopName: 'Other source same id',
          active: true,
        });
        await h.seedShop({
          _id: idFor('65e', 51),
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 5002,
          shopName: 'Missing source same id',
          active: true,
        });
        const decoyBefore = await shopShot(h, SHOP_DECOY);
        const otherSourceBefore = await shopShot(h, SHOP_OTHER_SOURCE);
        const missingSourceBefore = await shopShot(h, idFor('65e', 51));

        // Insert path
        await h.port().upsertShop(
          buildXtraShopUpsertFilter(INVOLVE_SHOP_SOURCE, 5002),
          {
            $set: {
              source: INVOLVE_SHOP_SOURCE,
              marketplace: INVOLVE_SHOP_MARKETPLACE,
              shopId: 5002,
              shopName: 'First insert',
              active: true,
              syncedAt: NOW,
            },
          },
          true,
        );
        const inserted = (await h.shops()).filter(
          (row) => row.shopId === 5002 && row.source === INVOLVE_SHOP_SOURCE,
        );
        expect(inserted).toHaveLength(1);
        expect(inserted[0].shopName).toBe('First insert');
        const insertedId = String(inserted[0]._id);

        // Matched update-in-place path
        await h.port().upsertShop(
          buildXtraShopUpsertFilter(INVOLVE_SHOP_SOURCE, 5002),
          {
            $set: {
              source: INVOLVE_SHOP_SOURCE,
              marketplace: INVOLVE_SHOP_MARKETPLACE,
              shopId: 5002,
              shopName: 'Updated in place',
              active: true,
              syncedAt: new Date(NOW.getTime() + 1000),
            },
          },
          true,
        );
        const after = (await h.shops()).filter(
          (row) => row.shopId === 5002 && row.source === INVOLVE_SHOP_SOURCE,
        );
        expect(after).toHaveLength(1);
        expect(String(after[0]._id)).toBe(insertedId);
        expect(after[0].shopName).toBe('Updated in place');

        expect(await shopShot(h, SHOP_DECOY)).toEqual(decoyBefore);
        expect(await shopShot(h, SHOP_OTHER_SOURCE)).toEqual(otherSourceBefore);
        expect(await shopShot(h, idFor('65e', 51))).toEqual(
          missingSourceBefore,
        );
      });

      it('upserts a new campaign, updates a matched campaign in place, and leaves decoys untouched', async () => {
        await h.seedCampaign({
          _id: CAMPAIGN_DECOY,
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 301,
          campaignName: 'Other banner',
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 51),
          source: 'other_source',
          campaignBannerId: 302,
          campaignName: 'Other source same id',
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 52),
          campaignBannerId: 302,
          campaignName: 'Missing source same id',
          active: true,
        });
        const decoyBefore = await campaignShot(h, CAMPAIGN_DECOY);
        const otherBefore = await campaignShot(h, idFor('65f', 51));
        const missingBefore = await campaignShot(h, idFor('65f', 52));

        await h.port().upsertCampaign(
          buildXtraCampaignUpsertFilter(INVOLVE_CAMPAIGN_SOURCE, 302),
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
        const inserted = (await h.campaigns()).filter(
          (row) =>
            row.campaignBannerId === 302 &&
            row.source === INVOLVE_CAMPAIGN_SOURCE,
        );
        expect(inserted).toHaveLength(1);
        const insertedId = String(inserted[0]._id);

        await h.port().upsertCampaign(
          buildXtraCampaignUpsertFilter(INVOLVE_CAMPAIGN_SOURCE, 302),
          {
            $set: {
              source: INVOLVE_CAMPAIGN_SOURCE,
              campaignBannerId: 302,
              campaignName: 'Updated',
              active: true,
              syncedAt: new Date(NOW.getTime() + 1000),
            },
          },
          true,
        );
        const after = (await h.campaigns()).filter(
          (row) =>
            row.campaignBannerId === 302 &&
            row.source === INVOLVE_CAMPAIGN_SOURCE,
        );
        expect(after).toHaveLength(1);
        expect(String(after[0]._id)).toBe(insertedId);
        expect(after[0].campaignName).toBe('Updated');

        expect(await campaignShot(h, CAMPAIGN_DECOY)).toEqual(decoyBefore);
        expect(await campaignShot(h, idFor('65f', 51))).toEqual(otherBefore);
        expect(await campaignShot(h, idFor('65f', 52))).toEqual(missingBefore);
      });
    });

    describe('softDeleteShops and softDeleteCampaigns', () => {
      it('soft-deletes two+ unseen active shops and a shop lacking shopId, leaving seen, inactive, other-source, and source-less rows untouched', async () => {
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
          _id: idFor('65e', 61),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 4004,
          active: true,
        });
        await h.seedShop({
          _id: idFor('65e', 62),
          source: INVOLVE_SHOP_SOURCE,
          active: true,
        });
        await h.seedShop({
          _id: idFor('65e', 63),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 4003,
          active: false,
          syncedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
        await h.seedShop({
          _id: SHOP_OTHER_SOURCE,
          source: 'other_source',
          shopId: 4005,
          active: true,
        });
        await h.seedShop({
          _id: idFor('65e', 64),
          shopId: 4006,
          active: true,
        });
        await h.seedShop({
          _id: idFor('65e', 65),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 4007,
          syncedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
        const inactiveBefore = await shopShot(h, idFor('65e', 63));
        const otherBefore = await shopShot(h, SHOP_OTHER_SOURCE);
        const missingSourceBefore = await shopShot(h, idFor('65e', 64));
        const missingActiveBefore = await shopShot(h, idFor('65e', 65));

        const modified = await h
          .port()
          .softDeleteShops(buildXtraShopSweepFilter([4001]), {
            $set: { active: false, syncedAt: NOW },
          });
        expect(modified).toBe(3);

        const rows = await h.shops();
        expect(rows.find((row) => String(row._id) === SHOP_A)?.active).toBe(
          true,
        );
        expect(rows.find((row) => String(row._id) === SHOP_DECOY)?.active).toBe(
          false,
        );
        expect(
          rows.find((row) => String(row._id) === idFor('65e', 61))?.active,
        ).toBe(false);
        expect(
          rows.find((row) => String(row._id) === idFor('65e', 62))?.active,
        ).toBe(false);
        expect(await shopShot(h, idFor('65e', 63))).toEqual(inactiveBefore);
        expect(await shopShot(h, SHOP_OTHER_SOURCE)).toEqual(otherBefore);
        expect(await shopShot(h, idFor('65e', 64))).toEqual(
          missingSourceBefore,
        );
        expect(await shopShot(h, idFor('65e', 65))).toEqual(
          missingActiveBefore,
        );
      });

      it('soft-deletes two+ unseen active campaigns and a campaign lacking campaignBannerId, leaving seen, inactive, other-source, source-less, and active-absent rows untouched', async () => {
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
        await h.seedCampaign({
          _id: idFor('65f', 61),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 604,
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 62),
          source: INVOLVE_CAMPAIGN_SOURCE,
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 63),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 603,
          active: false,
          syncedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
        await h.seedCampaign({
          _id: idFor('65f', 64),
          source: 'other_source',
          campaignBannerId: 605,
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 65),
          campaignBannerId: 606,
          active: true,
        });
        await h.seedCampaign({
          _id: idFor('65f', 66),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 607,
          syncedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
        const inactiveBefore = await campaignShot(h, idFor('65f', 63));
        const otherBefore = await campaignShot(h, idFor('65f', 64));
        const missingSourceBefore = await campaignShot(h, idFor('65f', 65));
        const missingActiveBefore = await campaignShot(h, idFor('65f', 66));

        const modified = await h
          .port()
          .softDeleteCampaigns(buildXtraCampaignSweepFilter([601]), {
            $set: { active: false, syncedAt: NOW },
          });
        expect(modified).toBe(3);

        const rows = await h.campaigns();
        expect(rows.find((row) => String(row._id) === CAMPAIGN_A)?.active).toBe(
          true,
        );
        expect(
          rows.find((row) => String(row._id) === CAMPAIGN_DECOY)?.active,
        ).toBe(false);
        expect(
          rows.find((row) => String(row._id) === idFor('65f', 61))?.active,
        ).toBe(false);
        expect(
          rows.find((row) => String(row._id) === idFor('65f', 62))?.active,
        ).toBe(false);
        expect(await campaignShot(h, idFor('65f', 63))).toEqual(inactiveBefore);
        expect(await campaignShot(h, idFor('65f', 64))).toEqual(otherBefore);
        expect(await campaignShot(h, idFor('65f', 65))).toEqual(
          missingSourceBefore,
        );
        expect(await campaignShot(h, idFor('65f', 66))).toEqual(
          missingActiveBefore,
        );
      });
    });

    describe('resolveOfferObjectId', () => {
      it('matches canonical or display name with country regex and skips decoys lacking or mismatching countries', async () => {
        // Decoy without countries stored before target
        await h.seedOffer({
          _id: OFFER_DECOY,
          offer_name: 'Shopee Thailand',
          offer_name_display: 'Shopee TH',
        });
        // Decoy with wrong country stored before target
        await h.seedOffer({
          _id: idFor('65c', 3),
          offer_name: 'Shopee Thailand',
          countries: 'Vietnam',
        });
        // Target matched via offer_name_display
        await h.seedOffer({
          _id: OFFER_A,
          offer_name: 'Internal Shopee',
          offer_name_display: 'Shopee Thailand',
          countries: 'Thailand, Malaysia',
        });

        await expect(
          h
            .port()
            .resolveOfferObjectId(
              buildXtraOfferResolveFilter('Shopee Thailand', 'Thailand'),
            ),
        ).resolves.toBe(OFFER_A);

        // Unscoped country (campaign sync) still finds canonical match
        await expect(
          h
            .port()
            .resolveOfferObjectId(
              buildXtraOfferResolveFilter('Internal Shopee', undefined),
            ),
        ).resolves.toBe(OFFER_A);

        await expect(
          h
            .port()
            .resolveOfferObjectId(
              buildXtraOfferResolveFilter('Missing Offer', 'Thailand'),
            ),
        ).resolves.toBeNull();
      });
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
      const filter = buildXtraShopFilter({}, NOW);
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
      await h.port().softDeleteShops(buildXtraShopSweepFilter(seen), {
        $set: { active: false },
      });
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
      const both = await h
        .port()
        .resolveOfferObjectId(
          buildXtraOfferResolveFilter('Shopee Thailand', undefined),
        );
      expect(both).toBe(OFFER_A);
      const mutant = await h.port().resolveOfferObjectId({
        offer_name: 'Shopee Thailand',
      });
      expect(mutant).toBeNull();
    });

    it('mutant: absent fee port answers undefined not a thrown read', async () => {
      await h.seedFee({ system: 12.5 });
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
        dateEnd: null,
        campaignBannerId: 1,
      });
      await h.seedCampaign({
        _id: CAMPAIGN_A,
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: 'Thailand',
        active: true,
        dateEnd: null,
        campaignBannerId: 2,
      });
      const rows = await h
        .port()
        .findCampaigns(
          buildXtraDealFilter({ country: 'TH' }, NOW)!,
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
