import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AffiliateCatalogPort,
  CatalogueCoverageRow,
} from './affiliate-catalog.port';

/**
 * The contract every `AffiliateCatalogPort` adapter keeps (#6402 Part 41).
 * The in-memory models run it in CI
 * (`affiliate-catalog.port.contract.fake.spec.ts`); a real replica set runs
 * it with `npm run test:mongo` (`affiliate-catalog.port.contract.mongo.spec.ts`),
 * which also pins the collection name. Data is synthetic.
 *
 * Each branch of the source fold has a row that is folded through it alone
 * (null, empty text), and a row with no source keeps its own group (#6844,
 * kept as it is). Each status clause has its own row (pending review,
 * rejected, another status, none). The latest sync time has an earlier one
 * beside it and a source with none. Groups come in no promised order, so
 * every test sorts them by source. Every group pins its exact keys, and the
 * read rejects on a store that is down.
 */
type Row = Record<string, unknown>;

export interface AffiliateCatalogContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AffiliateCatalogPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes programmes exactly as given, outside the port. */
  storeProgrammes(...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): AffiliateCatalogPort;
  /** False on PG (`0033_offers.sql` folds omitted and explicit `null` `source` into SQL NULL). */
  supportsNullSourceDistinction?: () => boolean;
}

const PROGRAMME = 5;

/** A fixed 24-hex id: `640241`, the kind, then the row number. */
const idOf = (n: number) =>
  new Types.ObjectId(
    `640241${PROGRAMME.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
const day = (d: number) =>
  new Date(`2026-11-${String(d).padStart(2, '0')}T05:00:00.000Z`);

/** An approved Involve programme. */
const programme = (n: number, over: Row = {}): Row => ({
  _id: idOf(n),
  source: 'involve',
  offer_id: 6000 + n,
  merchant_id: 6000 + n,
  offer_name: `Synthetic Coverage ${n}`,
  status: 'approved',
  createdAt: day(1),
  updatedAt: day(1),
  ...over,
});

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** One group, with every count and the time it was last synced. */
const group = (
  source: unknown,
  total: number,
  approved: number,
  pending_review: number,
  rejected: number,
  last_synced_at: Date | null = null,
): CatalogueCoverageRow => ({
  source,
  total,
  approved,
  pending_review,
  rejected,
  last_synced_at,
});

/** Groups in a fixed order: the group with no source first, then by name. */
const bySource = (rows: CatalogueCoverageRow[]) =>
  [...rows].sort((a, b) =>
    a.source === null
      ? -1
      : b.source === null
        ? 1
        : String(a.source).localeCompare(String(b.source)),
  );

export function describeAffiliateCatalogPortContract(
  name: string,
  harness: () => AffiliateCatalogContractHarness,
): void {
  describe(`AffiliateCatalogPort contract: ${name}`, () => {
    let h: AffiliateCatalogContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const store = (...rows: Row[]) => h.storeProgrammes(...rows.map(clean));
    const coverage = async () => bySource(await h.port().coverageBySource());

    describe('coverageBySource', () => {
      it('answers no group for no programmes', async () => {
        await expect(h.port().coverageBySource()).resolves.toEqual([]);
      });

      it('groups the programmes by source and counts each status', async () => {
        await store(
          programme(1, { partner_last_synced_at: day(3) }),
          programme(2, {
            status: 'pending_review',
            partner_last_synced_at: day(5),
          }),
          programme(3, { status: 'rejected' }),
          programme(4, { source: 'optimise', status: undefined }),
          programme(5, { source: 'optimise', status: 'pending_review' }),
          programme(6, {
            source: 'accesstrade',
            partner_last_synced_at: day(4),
          }),
        );
        await expect(coverage()).resolves.toStrictEqual([
          group('accesstrade', 1, 1, 0, 0, day(4)),
          group('involve', 3, 1, 1, 1, day(5)),
          group('optimise', 2, 1, 1, 0, null),
        ]);
      });

      it('files a row whose source is null under involve, through that branch alone', async () => {
        await store(programme(7, { source: null }));
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 1, 1, 0, 0),
        ]);
      });

      it('files a row whose source is empty text under involve, through that branch alone', async () => {
        await store(programme(8, { source: '' }));
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 1, 1, 0, 0),
        ]);
      });

      it('keeps a row with no source in a group of its own, apart from involve (#6844, kept)', async () => {
        if (h.supportsNullSourceDistinction?.() === false) return;
        await store(
          programme(9, { source: undefined, status: 'rejected' }),
          programme(10),
          programme(11, { source: null }),
          programme(12, { source: '' }),
        );
        await expect(coverage()).resolves.toStrictEqual([
          group(null, 1, 0, 0, 1),
          group('involve', 3, 3, 0, 0),
        ]);
      });

      it('keeps a source outside the known ones in its own group', async () => {
        await store(programme(13, { source: 'synthetic-partner' }));
        await expect(coverage()).resolves.toStrictEqual([
          group('synthetic-partner', 1, 1, 0, 0),
        ]);
      });

      it('counts a row with no status or another status as approved', async () => {
        await store(
          programme(14, { status: undefined }),
          programme(15, { status: 'synthetic-other' }),
          programme(16, { status: null }),
        );
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 3, 3, 0, 0),
        ]);
      });

      it('counts a pending review row as pending alone', async () => {
        await store(programme(17, { status: 'pending_review' }));
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 1, 0, 1, 0),
        ]);
      });

      it('counts a rejected row as rejected alone', async () => {
        await store(programme(18, { status: 'rejected' }));
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 1, 0, 0, 1),
        ]);
      });

      it('takes the latest sync time of a source, whatever the order it was stored in', async () => {
        await store(
          programme(19, { partner_last_synced_at: day(9) }),
          programme(20, { partner_last_synced_at: day(12) }),
          programme(21, { partner_last_synced_at: day(10) }),
          programme(22, { partner_last_synced_at: null }),
          programme(23),
        );
        await expect(coverage()).resolves.toStrictEqual([
          group('involve', 5, 5, 0, 0, day(12)),
        ]);
      });

      it('answers each group with exactly its source, counts and time', async () => {
        await store(programme(24, { partner_last_synced_at: day(6) }));
        const [row] = await h.port().coverageBySource();
        expectExactPortRow(row, [
          'source',
          'total',
          'approved',
          'pending_review',
          'rejected',
          'last_synced_at',
        ]);
      });

      it('rejects on a store that is down, never answers no groups', async () => {
        await expect(h.brokenPort().coverageBySource()).rejects.toBeInstanceOf(
          Error,
        );
      });
    });
  });
}
