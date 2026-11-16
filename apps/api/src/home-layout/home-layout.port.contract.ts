import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { HomeLayoutPort, HomeLayoutRecord } from './home-layout.port';

/**
 * The contract every `HomeLayoutPort` adapter keeps (#6395 Part 3). The
 * MongoDB adapter runs it now; the Postgres adapter runs the same suite, so
 * the two cannot drift.
 */
export interface HomeLayoutContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): HomeLayoutPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Every stored layout, read outside the port, without store-only fields
   * (for MongoDB, `_id` and `__v`).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): HomeLayoutPort;
}

const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');

const ORDER = [
  { id: 'quest_promo', state: 'live' },
  { id: 'hero_banners', state: 'live' },
  { id: 'categories', state: 'hidden' },
  { id: 'top_brands', state: 'live' },
  { id: 'landing_rails', state: 'live' },
];

function layout(overrides: Partial<HomeLayoutRecord> = {}): HomeLayoutRecord {
  return {
    market: 'TH',
    modules: ORDER.map((row) => ({ ...row })),
    updated_at: T0,
    updated_by: 'admin-1',
    ...overrides,
  };
}

export function describeHomeLayoutPortContract(
  name: string,
  harness: () => HomeLayoutContractHarness,
): void {
  describe(`HomeLayoutPort contract: ${name}`, () => {
    let h: HomeLayoutContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds nothing for a market with no layout', async () => {
      await expect(h.port().findByMarket('TH')).resolves.toBeNull();
    });

    it('adds a layout and finds it back whole, the module order included', async () => {
      const port = h.port();
      await port.replace(layout());
      const found = await port.findByMarket('TH');
      expectPlainRow(found);
      expect(found).toEqual(expect.objectContaining(layout()));
      expect(found?.updated_at).toBeInstanceOf(Date);
      expect(await h.stored()).toEqual([layout()]);
    });

    it('replacing again overwrites every field, reorders the modules and keeps one row', async () => {
      const port = h.port();
      await port.replace(layout());
      const next = layout({
        modules: [...ORDER]
          .reverse()
          .map((row) => ({ ...row, state: 'hidden' })),
        updated_at: T1,
        updated_by: 'admin-2',
      });
      await port.replace(next);
      expect(await h.stored()).toEqual([next]);
      const found = await port.findByMarket('TH');
      expectPlainRow(found);
      expect(found).toEqual(expect.objectContaining(next));
    });

    it('keeps one layout per market, found by its exact code', async () => {
      const port = h.port();
      const th = layout();
      const vn = layout({ market: 'VN', modules: ORDER.slice(0, 2) });
      await port.replace(th);
      await port.replace(vn);
      const foundTh = await port.findByMarket('TH');
      expectPlainRow(foundTh);
      expect(foundTh).toEqual(expect.objectContaining(th));
      const foundVn = await port.findByMarket('VN');
      expectPlainRow(foundVn);
      expect(foundVn).toEqual(expect.objectContaining(vn));
      // The service upper-cases a market before it asks; the store does not.
      await expect(port.findByMarket('th')).resolves.toBeNull();
      expect(await h.stored()).toHaveLength(2);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.findByMarket('TH')).rejects.toThrow();
      await expect(port.replace(layout())).rejects.toThrow();
    });
  });
}
