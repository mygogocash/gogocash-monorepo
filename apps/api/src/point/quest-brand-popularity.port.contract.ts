import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandPopularityRow } from './quest-brand-popularity';
import type { QuestBrandPopularityPort } from './quest-brand-popularity.port';

/**
 * The contract every `QuestBrandPopularityPort` adapter keeps (#6403 Part 2a).
 * The MongoDB adapter runs it on a real replica set and on an in-memory fake
 * of the Conversion model; a Postgres adapter runs the same suite.
 *
 * Each condition of the read has its own decoy: a merchant whose rows match
 * every other condition and differ in that one alone, with more rows than the
 * merchants that must count, so a dropped condition changes the answer. Each
 * of the two statuses has a merchant that counts only through it. The order
 * is shown with ties, and the cut with one more merchant than the limit, a
 * tie at the cut included. A store failure rejects with an error whose message
 * is not the unbuilt-port sentinel, so the red run, which points the port at
 * a stub that throws it, fails on the assertion. Data is synthetic.
 */
const UNBUILT_BRAND_POPULARITY_PORT =
  'quest brand popularity port is not built';

export interface QuestBrandPopularityContractHarness {
  port(): QuestBrandPopularityPort;
  reset(): Promise<void>;
  /** Conversion rows, written outside the port. A key a row lacks is absent, never null. */
  storeConversions(rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): QuestBrandPopularityPort;
  capabilities?: {
    /** True on PostgreSQL, where `0006_core_conversions.sql` marks `conversions.merchant_id` `NOT NULL`. */
    requiredConversionMerchantId?: boolean;
    /** True on PostgreSQL, where `0006_core_conversions.sql` marks `conversions.conversion_status` `NOT NULL`. */
    requiredConversionStatus?: boolean;
  };
}

type Row = Record<string, unknown>;

/** A member id on every row: no read may return it. */
const MEMBER = 'member-never-read';

/** A status argument that leaves `conversion_status` out of the row. */
const NO_STATUS = Symbol('no status');

/**
 * `count` conversions of one merchant. Every row names the same offer, so a
 * count grouped by anything but the merchant comes out wrong. `merchant`
 * undefined leaves the key out of the row.
 */
function conversions(
  merchant: number | null | undefined,
  count: number,
  status: string | typeof NO_STATUS = 'approved',
): Row[] {
  return Array.from({ length: count }, () => {
    const row: Row = { user_id: MEMBER, offer_id: 7 };
    if (status !== NO_STATUS) row.conversion_status = status;
    if (merchant !== undefined) row.merchant_id = merchant;
    return row;
  });
}

const rank = (rows: Array<[number, number]>): BrandPopularityRow[] =>
  rows.map(([merchant, count]) => ({ _id: merchant, conversions: count }));

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect((caught as Error).message).not.toContain(
      UNBUILT_BRAND_POPULARITY_PORT,
    );
  });
}

export function describeQuestBrandPopularityPortContract(
  name: string,
  harness: () => QuestBrandPopularityContractHarness,
): void {
  describe(`QuestBrandPopularityPort contract: ${name}`, () => {
    let h: QuestBrandPopularityContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('answers an empty list when no conversion is stored', async () => {
      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual([]);
    });

    it("counts each merchant's approved conversions, most first", async () => {
      await h.storeConversions([
        ...conversions(12, 2),
        ...conversions(11, 5),
        ...conversions(13, 9),
      ]);

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank([
          [13, 9],
          [11, 5],
          [12, 2],
        ]),
      );
    });

    it('counts a merchant whose conversions are only approved', async () => {
      await h.storeConversions([
        ...conversions(21, 3, 'approved'),
        ...conversions(22, 1, 'paid'),
      ]);

      const rows = await h.port().mostConvertingMerchants(25);
      expect(rows).toContainEqual({ _id: 21, conversions: 3 });
    });

    it('counts a merchant whose conversions are only paid', async () => {
      await h.storeConversions([
        ...conversions(21, 1, 'approved'),
        ...conversions(22, 3, 'paid'),
      ]);

      const rows = await h.port().mostConvertingMerchants(25);
      expect(rows).toContainEqual({ _id: 22, conversions: 3 });
    });

    it('adds the approved and the paid conversions of one merchant', async () => {
      await h.storeConversions([
        ...conversions(23, 2, 'approved'),
        ...conversions(23, 3, 'paid'),
      ]);

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank([[23, 5]]),
      );
    });

    it('leaves out a conversion with another status or another spelling', async () => {
      await h.storeConversions([
        ...conversions(31, 1, 'approved'),
        ...conversions(39, 4, 'pending'),
        ...conversions(39, 4, 'rejected'),
        ...conversions(39, 4, 'Approved'),
        ...conversions(39, 4, ' paid'),
        ...conversions(39, 4, 'PAID'),
        ...(h.capabilities?.requiredConversionStatus
          ? []
          : conversions(39, 4, NO_STATUS)),
      ]);

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank([[31, 1]]),
      );
    });

    it('leaves out a conversion with no merchant id or a null one', async () => {
      if (h.capabilities?.requiredConversionMerchantId) {
        return;
      }
      await h.storeConversions([
        ...conversions(41, 1, 'approved'),
        ...conversions(null, 6, 'approved'),
        ...conversions(undefined, 6, 'paid'),
      ]);

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank([[41, 1]]),
      );
    });

    it('orders equal counts by merchant id, lowest first', async () => {
      await h.storeConversions([
        ...conversions(53, 3),
        ...conversions(51, 3),
        ...conversions(59, 8),
        ...conversions(52, 3),
        ...conversions(50, 1),
      ]);

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank([
          [59, 8],
          [51, 3],
          [52, 3],
          [53, 3],
          [50, 1],
        ]),
      );
    });

    it('answers at most limit rows, cut after the order', async () => {
      await h.storeConversions([
        ...conversions(61, 1),
        ...conversions(62, 9),
        ...conversions(63, 5),
      ]);

      await expect(h.port().mostConvertingMerchants(2)).resolves.toEqual(
        rank([
          [62, 9],
          [63, 5],
        ]),
      );
    });

    it('gives the place at the cut to the lower merchant id of a tie', async () => {
      await h.storeConversions([
        ...conversions(74, 5),
        ...conversions(71, 9),
        ...conversions(72, 5),
      ]);

      await expect(h.port().mostConvertingMerchants(2)).resolves.toEqual(
        rank([
          [71, 9],
          [72, 5],
        ]),
      );
    });

    it('answers 25 places, the catalogue limit, when 26 merchants have conversions', async () => {
      const merchants: Array<[number, number]> = Array.from(
        { length: 26 },
        (_, index) => [100 + index, 30 - index],
      );
      await h.storeConversions(
        merchants.flatMap(([merchant, count]) => conversions(merchant, count)),
      );

      await expect(h.port().mostConvertingMerchants(25)).resolves.toEqual(
        rank(merchants.slice(0, 25)),
      );
    });

    it('answers plain rows with no member data', async () => {
      await h.storeConversions(conversions(81, 2));

      const rows = await h.port().mostConvertingMerchants(25);
      expectPlainRow(rows);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(['_id', 'conversions']);
      }
    });

    it('rejects when the store fails, never an empty list', async () => {
      await expectStoreFailure(() =>
        h.brokenPort().mostConvertingMerchants(25),
      );
    });
  });
}
