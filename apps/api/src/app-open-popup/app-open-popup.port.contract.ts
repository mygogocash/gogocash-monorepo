import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { AppOpenPopupPort, AppOpenPopupRow } from './app-open-popup.port';

/**
 * The contract every `AppOpenPopupPort` adapter keeps (#6395 Part 4). The
 * MongoDB adapter runs it now; the Postgres adapter runs the same suite, so
 * the two cannot drift.
 */
export interface AppOpenPopupContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AppOpenPopupPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Every stored set, read outside the port, without store-only fields (for
   * MongoDB, `_id`, `__v` and the schema's timestamps).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Stores the legacy TH singleton (no market) with these popups. */
  storeLegacyThSet(popups: AppOpenPopupRow[]): Promise<void>;
  /** The legacy singleton's key, as the store spells it. */
  legacyKey: string;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AppOpenPopupPort;
}

function popup(overrides: Partial<AppOpenPopupRow> = {}): AppOpenPopupRow {
  return {
    popup_id: 'pop-a',
    order: 1,
    image_desktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    image_mobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: 'quest',
    duration: '5',
    start_date: '2026-11-01',
    end_forever: false,
    end_date: '2026-11-30',
    enabled: true,
    platforms: ['ios', 'android'],
    ...overrides,
  };
}

const A = popup();
const B = popup({
  popup_id: 'pop-b',
  order: 2,
  link: '',
  duration: 'until_close',
  start_date: '',
  end_forever: true,
  end_date: '',
  enabled: false,
  platforms: ['web'],
});
const C = popup({ popup_id: 'pop-c', order: 1, image_mobile: '' });

const popupIds = (set: { popups?: unknown } | null | undefined) => {
  expectPlainRow(set);
  return ((set?.popups as Array<{ popup_id?: unknown }> | undefined) ?? []).map(
    (row) => row.popup_id,
  );
};

export function describeAppOpenPopupPortContract(
  name: string,
  harness: () => AppOpenPopupContractHarness,
): void {
  describe(`AppOpenPopupPort contract: ${name}`, () => {
    let h: AppOpenPopupContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds nothing in an empty store, for a market or for TH', async () => {
      await expect(h.port().findMarketSet('VN')).resolves.toBeNull();
      await expect(h.port().findThSet()).resolves.toBeNull();
    });

    it('adds a market set keyed on its code, returns it after the write and finds it back whole, in order', async () => {
      const port = h.port();
      const saved = await port.replaceMarketSet('VN', [A, B]);
      expectPlainRow(saved);
      expect(saved).toEqual(
        expect.objectContaining({ key: 'VN', market: 'VN', popups: [A, B] }),
      );
      const found = await port.findMarketSet('VN');
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({ key: 'VN', market: 'VN', popups: [A, B] }),
      );
      expect(await h.stored()).toEqual([
        { key: 'VN', market: 'VN', popups: [A, B] },
      ]);
    });

    it('replacing a market set again replaces the whole array and keeps one set', async () => {
      const port = h.port();
      await port.replaceMarketSet('VN', [A, B]);
      const saved = await port.replaceMarketSet('VN', [C]);
      expect(popupIds(saved)).toEqual(['pop-c']);
      expect(await h.stored()).toEqual([
        { key: 'VN', market: 'VN', popups: [C] },
      ]);
      const cleared = await port.replaceMarketSet('VN', []);
      expect(popupIds(cleared)).toEqual([]);
      expect(await h.stored()).toEqual([
        { key: 'VN', market: 'VN', popups: [] },
      ]);
    });

    it('finds a market set by its exact code only, and never as the TH set', async () => {
      const port = h.port();
      await port.replaceMarketSet('VN', [A]);
      await port.replaceMarketSet('SG', [B]);
      expect(popupIds(await port.findMarketSet('VN'))).toEqual(['pop-a']);
      expect(popupIds(await port.findMarketSet('SG'))).toEqual(['pop-b']);
      // The service upper-cases a market before it asks; the store does not.
      await expect(port.findMarketSet('vn')).resolves.toBeNull();
      await expect(port.findThSet()).resolves.toBeNull();
    });

    it('reads the legacy singleton as the TH set when no set has market TH', async () => {
      await h.storeLegacyThSet([A, B]);
      const port = h.port();
      expect(popupIds(await port.findThSet())).toEqual(['pop-a', 'pop-b']);
      await expect(port.findMarketSet('TH')).resolves.toBeNull();
    });

    it('prefers the set with market TH over the legacy singleton', async () => {
      await h.storeLegacyThSet([A]);
      const port = h.port();
      await port.replaceMarketSet('TH', [C]);
      expect(popupIds(await port.findThSet())).toEqual(['pop-c']);
    });

    it('replacing the TH set on an empty store adds the legacy singleton, with no market', async () => {
      const saved = await h.port().replaceThSet([A, B]);
      expect(popupIds(saved)).toEqual(['pop-a', 'pop-b']);
      expect(await h.stored()).toEqual([{ key: h.legacyKey, popups: [A, B] }]);
      expect(popupIds(await h.port().findThSet())).toEqual(['pop-a', 'pop-b']);
    });

    it('replacing the TH set writes the legacy singleton in place when it is the live one', async () => {
      await h.storeLegacyThSet([A, B]);
      const saved = await h.port().replaceThSet([C]);
      expect(popupIds(saved)).toEqual(['pop-c']);
      expect(await h.stored()).toEqual([{ key: h.legacyKey, popups: [C] }]);
    });

    it('replacing the TH set writes the set with market TH and leaves the legacy singleton as it is', async () => {
      await h.storeLegacyThSet([A]);
      const port = h.port();
      await port.replaceMarketSet('TH', [B]);
      const saved = await port.replaceThSet([C]);
      expectPlainRow(saved);
      expect(saved).toEqual(
        expect.objectContaining({ market: 'TH', popups: [C] }),
      );
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining([
          { key: h.legacyKey, popups: [A] },
          { key: 'TH', market: 'TH', popups: [C] },
        ]),
      );
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.findMarketSet('VN')).rejects.toThrow();
      await expect(port.findThSet()).rejects.toThrow();
      await expect(port.replaceMarketSet('VN', [A])).rejects.toThrow();
      await expect(port.replaceThSet([A])).rejects.toThrow();
    });
  });
}
