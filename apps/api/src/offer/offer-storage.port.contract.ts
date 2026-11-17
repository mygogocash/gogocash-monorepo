import { LANDING_RAIL_MARKET_INDEX_NAME } from './landing-rail-market-index.reporter';
import type { OfferStoragePort } from './offer-storage.port';
import { SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME } from './specific-page-banner-market-index.reporter';

/**
 * The contract every `OfferStoragePort` adapter keeps (#6463 Part 7).
 * The MongoDB adapter runs it now. A later store runs the same suite.
 *
 * The landing-rail backfill is an `$or` of three branches. `{ market: null }`
 * also matches a missing field, so a row with no `market` does not by itself
 * prove the `$exists: false` branch. The sent filter does. Each other branch
 * has a row that matches only through it: `null` (the field is present) and
 * `''`. A set market (`VN`, `TH`, `ID`, a space) matches none and must stay
 * byte for byte, including when no row matches.
 */

export type RailSeed = {
  id: string;
  railId: string;
  /** Leave out to store no `market` field. `null` is stored null. */
  market?: string | null;
};

export type StoredIndex = {
  name: string;
  key: Record<string, number>;
  unique: boolean;
  sparse: boolean;
};

export type StorageCollection =
  'landingrailconfigs' | 'specific_page_banners' | 'offers';

export type SentUpdate = { filter: unknown; update: unknown };

export interface OfferStorageContractHarness {
  port(): OfferStoragePort;
  brokenPort(): OfferStoragePort;
  reset(): Promise<void>;
  dbName(): string;
  seedLandingRails(rows: readonly RailSeed[]): Promise<void>;
  /** Canonical documents, sorted by id, for an untouched-row compare. */
  landingRailSnapshots(): Promise<string[]>;
  /** `market` is omitted when the field is absent, and `null` when stored null. */
  landingRails(): Promise<
    Array<{ id: string; railId: string; market?: string | null }>
  >;
  setIndexes(
    collection: StorageCollection,
    indexes: readonly StoredIndex[],
  ): Promise<void>;
  /** User indexes only, in name order. `_id_` is left out. */
  indexes(collection: StorageCollection): Promise<StoredIndex[]>;
  /**
   * Every `updateMany` the landing-rail method sent since `reset`, in order.
   * Both the fake and MongoDB report the filter and update the adapter passed.
   */
  landingRailUpdates(): SentUpdate[];
}

const ABSENT = '665f0c0ffee0000000000701';
const NULL_MARKET = '665f0c0ffee0000000000702';
const EMPTY = '665f0c0ffee0000000000703';
const VN = '665f0c0ffee0000000000704';
const TH = '665f0c0ffee0000000000705';
const ID = '665f0c0ffee0000000000706';
const SPACE = '665f0c0ffee0000000000707';

const BACKFILL = {
  filter: {
    $or: [{ market: { $exists: false } }, { market: null }, { market: '' }],
  },
  update: { $set: { market: 'TH' } },
};

const RAIL_INDEX: StoredIndex = {
  name: LANDING_RAIL_MARKET_INDEX_NAME,
  key: { railId: 1, market: 1 },
  unique: true,
  sparse: false,
};

const BANNER_INDEX: StoredIndex = {
  name: SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
  key: { target: 1, market: 1 },
  unique: true,
  sparse: true,
};

function described(index: StoredIndex) {
  return {
    name: index.name,
    key: Object.entries(index.key),
    unique: index.unique,
    sparse: index.sparse,
  };
}

async function expectIndexes(
  h: OfferStorageContractHarness,
  collection: StorageCollection,
  indexes: readonly StoredIndex[],
): Promise<void> {
  const got = (await h.indexes(collection)).map(described);
  const want = indexes.map(described);
  expect(got).toEqual([...want].sort((a, b) => (a.name < b.name ? -1 : 1)));
}

export function describeOfferStoragePortContract(
  name: string,
  harness: () => OfferStorageContractHarness,
): void {
  describe(`OfferStoragePort (${name})`, () => {
    let h: OfferStorageContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('ensureLandingRailMarketIndex', () => {
      it('sends the absent, null and empty branches in the backfill', async () => {
        await h.port().ensureLandingRailMarketIndex();

        expect(h.landingRailUpdates()).toEqual([BACKFILL]);
      });

      it('backfills a market field that is absent', async () => {
        await h.seedLandingRails([{ id: ABSENT, railId: 'absent-market' }]);

        await h.port().ensureLandingRailMarketIndex();

        expect(await h.landingRails()).toEqual([
          { id: ABSENT, railId: 'absent-market', market: 'TH' },
        ]);
      });

      it('backfills a market that is null and not absent', async () => {
        await h.seedLandingRails([
          { id: NULL_MARKET, railId: 'null-market', market: null },
        ]);

        await h.port().ensureLandingRailMarketIndex();

        expect(await h.landingRails()).toEqual([
          { id: NULL_MARKET, railId: 'null-market', market: 'TH' },
        ]);
      });

      it('backfills a market that is an empty string', async () => {
        await h.seedLandingRails([
          { id: EMPTY, railId: 'empty-market', market: '' },
        ]);

        await h.port().ensureLandingRailMarketIndex();

        expect(await h.landingRails()).toEqual([
          { id: EMPTY, railId: 'empty-market', market: 'TH' },
        ]);
      });

      it('leaves VN, TH, ID and a space byte for byte while the three branches are written', async () => {
        await h.seedLandingRails([
          { id: ABSENT, railId: 'absent-market' },
          { id: NULL_MARKET, railId: 'null-market', market: null },
          { id: EMPTY, railId: 'empty-market', market: '' },
          { id: VN, railId: 'vn-market', market: 'VN' },
          { id: TH, railId: 'th-market', market: 'TH' },
          { id: ID, railId: 'id-market', market: 'ID' },
          { id: SPACE, railId: 'space-market', market: ' ' },
        ]);
        const kept = async (id: string) =>
          (await h.landingRailSnapshots()).find((row) => row.includes(id));
        const vn = await kept(VN);
        const th = await kept(TH);
        const id = await kept(ID);
        const space = await kept(SPACE);

        await h.port().ensureLandingRailMarketIndex();

        const after = await h.landingRailSnapshots();
        expect(after.find((row) => row.includes(VN))).toBe(vn);
        expect(after.find((row) => row.includes(TH))).toBe(th);
        expect(after.find((row) => row.includes(ID))).toBe(id);
        expect(after.find((row) => row.includes(SPACE))).toBe(space);
        expect(await h.landingRails()).toEqual(
          expect.arrayContaining([
            { id: ABSENT, railId: 'absent-market', market: 'TH' },
            { id: NULL_MARKET, railId: 'null-market', market: 'TH' },
            { id: EMPTY, railId: 'empty-market', market: 'TH' },
          ]),
        );
      });

      it('leaves every already-set market untouched when none of the three branches match', async () => {
        await h.seedLandingRails([
          { id: VN, railId: 'vn-market', market: 'VN' },
          { id: TH, railId: 'th-market', market: 'TH' },
          { id: ID, railId: 'id-market', market: 'ID' },
          { id: SPACE, railId: 'space-market', market: ' ' },
        ]);
        const before = await h.landingRailSnapshots();

        const ready = await h.port().ensureLandingRailMarketIndex();

        expect(await h.landingRailSnapshots()).toEqual(before);
        expect(ready.droppedLegacyName).toBeNull();
        expect(ready.dbName).toBe(h.dbName());
        expect(h.landingRailUpdates()).toEqual([BACKFILL]);
      });

      it('drops only the legacy unique railId index and creates the compound unique', async () => {
        await h.setIndexes('landingrailconfigs', [
          {
            name: 'railId_1',
            key: { railId: 1 },
            unique: true,
            sparse: false,
          },
          { name: 'slug_1', key: { slug: 1 }, unique: true, sparse: false },
        ]);

        const ready = await h.port().ensureLandingRailMarketIndex();

        expect(ready.droppedLegacyName).toBe('railId_1');
        expect(ready.dbName).toBe(h.dbName());
        await expectIndexes(h, 'landingrailconfigs', [
          RAIL_INDEX,
          {
            name: 'slug_1',
            key: { slug: 1 },
            unique: true,
            sparse: false,
          },
        ]);
      });

      it('keeps a non-unique railId index', async () => {
        await h.setIndexes('landingrailconfigs', [
          {
            name: 'railId_1',
            key: { railId: 1 },
            unique: false,
            sparse: false,
          },
        ]);

        const ready = await h.port().ensureLandingRailMarketIndex();

        expect(ready.droppedLegacyName).toBeNull();
        await expectIndexes(h, 'landingrailconfigs', [
          RAIL_INDEX,
          {
            name: 'railId_1',
            key: { railId: 1 },
            unique: false,
            sparse: false,
          },
        ]);
      });

      it('does not drop a unique railId index whose name is the compound name', async () => {
        await h.setIndexes('landingrailconfigs', [
          {
            name: LANDING_RAIL_MARKET_INDEX_NAME,
            key: { railId: 1 },
            unique: true,
            sparse: false,
          },
        ]);

        await expect(h.port().ensureLandingRailMarketIndex()).rejects.toThrow();
        await expectIndexes(h, 'landingrailconfigs', [
          {
            name: LANDING_RAIL_MARKET_INDEX_NAME,
            key: { railId: 1 },
            unique: true,
            sparse: false,
          },
        ]);
      });

      it('is safe to call again once the compound index exists', async () => {
        await h.setIndexes('landingrailconfigs', [RAIL_INDEX]);
        await h.seedLandingRails([
          { id: TH, railId: 'th-market', market: 'TH' },
        ]);

        const first = await h.port().ensureLandingRailMarketIndex();
        const second = await h.port().ensureLandingRailMarketIndex();

        expect(first.droppedLegacyName).toBeNull();
        expect(second.droppedLegacyName).toBeNull();
        expect(second.dbName).toBe(h.dbName());
        await expectIndexes(h, 'landingrailconfigs', [RAIL_INDEX]);
        expect(h.landingRailUpdates()).toEqual([BACKFILL, BACKFILL]);
      });

      it('throws when the store refuses the backfill, and writes no landing-rail row', async () => {
        await h.seedLandingRails([
          { id: VN, railId: 'vn-market', market: 'VN' },
        ]);
        const before = await h.landingRailSnapshots();

        await expect(
          h.brokenPort().ensureLandingRailMarketIndex(),
        ).rejects.toThrow();
        expect(await h.landingRailSnapshots()).toEqual(before);
      });
    });

    describe('ensureSpecificPageBannerMarketIndex', () => {
      it('drops a unique target index and no other index', async () => {
        await h.setIndexes('specific_page_banners', [
          { name: 'target_1', key: { target: 1 }, unique: true, sparse: false },
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
        ]);

        const ready = await h.port().ensureSpecificPageBannerMarketIndex();

        expect(ready.droppedNames).toEqual(['target_1']);
        expect(ready.dbName).toBe(h.dbName());
        await expectIndexes(h, 'specific_page_banners', [
          BANNER_INDEX,
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
        ]);
      });

      it('drops a unique market index and no other index', async () => {
        await h.setIndexes('specific_page_banners', [
          {
            name: 'uniq_banner_home_market',
            key: { market: 1 },
            unique: true,
            sparse: true,
          },
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
        ]);

        const ready = await h.port().ensureSpecificPageBannerMarketIndex();

        expect(ready.droppedNames).toEqual(['uniq_banner_home_market']);
        await expectIndexes(h, 'specific_page_banners', [
          BANNER_INDEX,
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
        ]);
      });

      it('drops a unique market index even when its name is the compound name', async () => {
        await h.setIndexes('specific_page_banners', [
          {
            name: SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
            key: { market: 1 },
            unique: true,
            sparse: false,
          },
        ]);

        const ready = await h.port().ensureSpecificPageBannerMarketIndex();

        expect(ready.droppedNames).toEqual([
          SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
        ]);
        await expectIndexes(h, 'specific_page_banners', [BANNER_INDEX]);
      });

      it('drops the legacy target and the cloned market index in list order', async () => {
        await h.setIndexes('specific_page_banners', [
          { name: 'target_1', key: { target: 1 }, unique: true, sparse: false },
          {
            name: 'uniq_banner_home_market',
            key: { market: 1 },
            unique: true,
            sparse: true,
          },
        ]);

        const ready = await h.port().ensureSpecificPageBannerMarketIndex();

        expect(ready.droppedNames).toEqual([
          'target_1',
          'uniq_banner_home_market',
        ]);
        await expectIndexes(h, 'specific_page_banners', [BANNER_INDEX]);
      });

      it('keeps a non-unique target, a non-unique market and a unique index on another key', async () => {
        await h.setIndexes('specific_page_banners', [
          {
            name: 'target_1',
            key: { target: 1 },
            unique: false,
            sparse: false,
          },
          {
            name: 'market_1',
            key: { market: 1 },
            unique: false,
            sparse: false,
          },
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
        ]);

        const ready = await h.port().ensureSpecificPageBannerMarketIndex();

        expect(ready.droppedNames).toEqual([]);
        expect(ready.dbName).toBe(h.dbName());
        await expectIndexes(h, 'specific_page_banners', [
          BANNER_INDEX,
          {
            name: 'market_1',
            key: { market: 1 },
            unique: false,
            sparse: false,
          },
          { name: 'page_1', key: { page: 1 }, unique: true, sparse: false },
          {
            name: 'target_1',
            key: { target: 1 },
            unique: false,
            sparse: false,
          },
        ]);
      });

      it('does not drop a unique target index whose name is the compound name', async () => {
        await h.setIndexes('specific_page_banners', [
          {
            name: SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
            key: { target: 1 },
            unique: true,
            sparse: false,
          },
        ]);

        await expect(
          h.port().ensureSpecificPageBannerMarketIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'specific_page_banners', [
          {
            name: SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME,
            key: { target: 1 },
            unique: true,
            sparse: false,
          },
        ]);
      });

      it('throws when the store cannot list indexes', async () => {
        await expect(
          h.brokenPort().ensureSpecificPageBannerMarketIndex(),
        ).rejects.toThrow();
      });
    });

    describe('dropLegacyOfferIndex', () => {
      it('drops only offer_id_1 and leaves every other index', async () => {
        await h.setIndexes('offers', [
          {
            name: 'offer_id_1',
            key: { offer_id: 1 },
            unique: true,
            sparse: false,
          },
          {
            name: 'merchant_id_1',
            key: { merchant_id: 1 },
            unique: true,
            sparse: false,
          },
          {
            name: 'source_1_offer_id_1',
            key: { source: 1, offer_id: 1 },
            unique: false,
            sparse: false,
          },
        ]);

        await expect(h.port().dropLegacyOfferIndex()).resolves.toBe(true);
        await expectIndexes(h, 'offers', [
          {
            name: 'merchant_id_1',
            key: { merchant_id: 1 },
            unique: true,
            sparse: false,
          },
          {
            name: 'source_1_offer_id_1',
            key: { source: 1, offer_id: 1 },
            unique: false,
            sparse: false,
          },
        ]);
      });

      it('drops nothing when offer_id_1 is absent', async () => {
        await h.setIndexes('offers', [
          {
            name: 'source_1_offer_id_1',
            key: { source: 1, offer_id: 1 },
            unique: false,
            sparse: false,
          },
        ]);

        await expect(h.port().dropLegacyOfferIndex()).resolves.toBe(false);
        await expectIndexes(h, 'offers', [
          {
            name: 'source_1_offer_id_1',
            key: { source: 1, offer_id: 1 },
            unique: false,
            sparse: false,
          },
        ]);
      });

      it('throws when the store cannot list indexes, and answers neither true nor false', async () => {
        await h.setIndexes('offers', [
          {
            name: 'merchant_id_1',
            key: { merchant_id: 1 },
            unique: true,
            sparse: false,
          },
        ]);

        await expect(h.brokenPort().dropLegacyOfferIndex()).rejects.toThrow();
        await expectIndexes(h, 'offers', [
          {
            name: 'merchant_id_1',
            key: { merchant_id: 1 },
            unique: true,
            sparse: false,
          },
        ]);
      });
    });
  });
}
