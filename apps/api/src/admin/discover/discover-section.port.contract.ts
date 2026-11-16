import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { DiscoverSectionPort } from './discover-section.port';

/**
 * The contract every `DiscoverSectionPort` adapter keeps (#6557 Q1B-2). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite, so the
 * two cannot drift.
 */
export interface DiscoverSectionContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): DiscoverSectionPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every stored section as raw documents, including `_id`, `__v`, timestamps. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Stores these sections directly outside the port, timestamps included. */
  store(...sections: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): DiscoverSectionPort;
}

const T0 = new Date('2026-11-15T05:00:00.000Z');

export function describeDiscoverSectionPortContract(
  name: string,
  harness: () => DiscoverSectionContractHarness,
): void {
  describe(`DiscoverSectionPort contract: ${name}`, () => {
    let h: DiscoverSectionContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds nothing in an empty store', async () => {
      const port = h.port();
      await expect(port.listSections()).resolves.toEqual([]);
      await expect(port.findByType('hero_banner')).resolves.toBeNull();
      await expect(
        port.findByTypeAndItem('hero_banner', 'hero-1'),
      ).resolves.toBeNull();
      await expect(
        port.replaceItems('6557d1000000000000000001', 0, []),
      ).resolves.toBe('stale');
      await expect(
        port.updateItem('hero_banner', 'hero-1', { custom_title: 'Nope' }),
      ).resolves.toBeNull();
      await expect(
        port.removeItem('hero_banner', 'hero-1'),
      ).resolves.toBeNull();
    });

    it('listSections sorts ascending by sort_order and returns plain rows', async () => {
      await h.store(
        {
          type: 'hero_banner',
          title: 'hero_banner',
          sort_order: 2,
          is_active: true,
          items: [],
          createdAt: T0,
          updatedAt: T0,
          __v: 0,
        },
        {
          type: 'trending_offer',
          title: 'trending_offer',
          sort_order: 0,
          is_active: true,
          items: [],
          createdAt: T0,
          updatedAt: T0,
          __v: 0,
        },
        {
          type: 'featured_merchant',
          title: 'featured_merchant',
          sort_order: 1,
          is_active: false,
          items: [],
          createdAt: T0,
          updatedAt: T0,
          __v: 0,
        },
      );
      const rows = await h.port().listSections();
      expectPlainRow(rows);
      expect(rows.map((r) => [r.type, r.sort_order, r.is_active])).toEqual([
        ['trending_offer', 0, true],
        ['featured_merchant', 1, false],
        ['hero_banner', 2, true],
      ]);
    });

    it('addItem upserts a missing section with defaults, bumps version, and preserves defaults on later adds', async () => {
      const port = h.port();
      const first = await port.addItem('featured_merchant', {
        offer_id: 'offer-1',
      });
      expectPlainRow(first);
      expectPlainRow(first?.items);
      expect(first).toEqual(
        expect.objectContaining({
          type: 'featured_merchant',
          title: 'featured_merchant',
          sort_order: 0,
          is_active: true,
          __v: 1,
          items: [{ offer_id: 'offer-1', custom_title: '', sort_order: 999 }],
        }),
      );

      const second = await port.addItem('featured_merchant', {
        offer_id: 'offer-2',
        custom_title: 'Second',
      });
      expectPlainRow(second);
      expect(second).toEqual(
        expect.objectContaining({
          type: 'featured_merchant',
          title: 'featured_merchant',
          sort_order: 0,
          is_active: true,
          __v: 2,
          items: [
            { offer_id: 'offer-1', custom_title: '', sort_order: 999 },
            { offer_id: 'offer-2', custom_title: 'Second', sort_order: 999 },
          ],
        }),
      );
    });

    it('addItem defaults null or empty custom_title to empty string and accepts empty offer_id without validators', async () => {
      const port = h.port();
      const created = await port.addItem('hero_banner', {
        offer_id: '',
        custom_title: null as unknown as string,
      });
      expectPlainRow(created);
      expect(created?.items).toEqual([
        { offer_id: '', custom_title: '', sort_order: 999 },
      ]);
    });

    it('findByType and findByTypeAndItem return plain rows with id, version, and item _id dropped', async () => {
      await h.store({
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 1,
        is_active: true,
        items: [
          {
            _id: 'hero-1',
            offer_id: 'offer-hero-1',
            custom_title: 'Hero one',
            sort_order: 0,
          },
          {
            _id: 'hero-2',
            offer_id: 'offer-hero-2',
            custom_title: 'Hero two',
            sort_order: 1,
          },
        ],
        createdAt: T0,
        updatedAt: T0,
        __v: 3,
      });

      const port = h.port();
      const byType = await port.findByType('hero_banner');
      expectPlainRow(byType);
      expectPlainRow(byType?.items);
      expect(byType).toEqual({
        id: expect.any(String),
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 1,
        is_active: true,
        version: 3,
        items: [
          { offer_id: 'offer-hero-1', custom_title: 'Hero one', sort_order: 0 },
          { offer_id: 'offer-hero-2', custom_title: 'Hero two', sort_order: 1 },
        ],
      });
      expect(byType?.items[0]).not.toHaveProperty('_id');

      const byItem = await port.findByTypeAndItem('hero_banner', 'hero-1');
      expectPlainRow(byItem);
      expectPlainRow(byItem?.items);
      expect(byItem).toEqual(byType);
      expect(byItem?.items[0]).not.toHaveProperty('_id');

      await expect(
        port.findByTypeAndItem('hero_banner', 'missing'),
      ).resolves.toBeNull();
    });

    it('replaceItems replaces items when id and version match, advances version and updatedAt, and returns stale otherwise', async () => {
      await h.store({
        type: 'trending_offer',
        title: 'trending_offer',
        sort_order: 0,
        is_active: true,
        items: [
          { offer_id: 'offer-1', custom_title: 'One', sort_order: 0 },
          { offer_id: 'offer-2', custom_title: 'Two', sort_order: 1 },
        ],
        createdAt: T0,
        updatedAt: T0,
        __v: 0,
      });

      const port = h.port();
      const initial = await port.findByType('trending_offer');
      expect(initial).not.toBeNull();

      const nextItems = [
        { offer_id: 'offer-2', custom_title: 'Two', sort_order: 0 },
        { offer_id: 'offer-1', custom_title: 'One', sort_order: 1 },
      ];
      await expect(
        port.replaceItems(initial!.id, initial!.version, nextItems),
      ).resolves.toBe('replaced');

      const after = await port.findByType('trending_offer');
      expect(after?.version).toBe(1);
      expect(after?.items).toEqual(nextItems);

      const storedAfter = await h.stored();
      expect((storedAfter[0].updatedAt as Date).getTime()).toBeGreaterThan(
        T0.getTime(),
      );

      // Reusing the stale version returns 'stale' and leaves items untouched.
      await expect(
        port.replaceItems(initial!.id, initial!.version, []),
      ).resolves.toBe('stale');

      // Wrong id with matching version also returns 'stale'.
      await expect(
        port.replaceItems('6557d1000000000000000099', after!.version, []),
      ).resolves.toBe('stale');

      const stillAfter = await port.findByType('trending_offer');
      expect(stillAfter?.items).toEqual(nextItems);
      expect(stillAfter?.version).toBe(1);
    });

    it('replaceItems validates items and leaves stored data unchanged when invalid', async () => {
      await h.store({
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 1,
        is_active: true,
        items: [{ offer_id: 'offer-1', custom_title: 'One', sort_order: 0 }],
        createdAt: T0,
        updatedAt: T0,
        __v: 0,
      });
      const port = h.port();
      const current = await port.findByType('hero_banner');
      await expect(
        port.replaceItems(current!.id, current!.version, [
          { offer_id: '', custom_title: 'Invalid', sort_order: 0 },
        ]),
      ).rejects.toThrow();

      const after = await port.findByType('hero_banner');
      expect(after?.version).toBe(0);
      expect(after?.items).toEqual([
        { offer_id: 'offer-1', custom_title: 'One', sort_order: 0 },
      ]);
    });

    it('updateItem updates only the given fields without bumping version', async () => {
      await h.store({
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 1,
        is_active: true,
        items: [
          {
            _id: 'hero-1',
            offer_id: 'offer-hero-1',
            custom_title: 'Original title',
            sort_order: 0,
          },
        ],
        createdAt: T0,
        updatedAt: T0,
        __v: 2,
      });
      const port = h.port();

      const onlySort = await port.updateItem('hero_banner', 'hero-1', {
        sort_order: 5,
      });
      expectPlainRow(onlySort);
      expectPlainRow(onlySort?.items);
      expect(onlySort).toEqual(
        expect.objectContaining({
          __v: 2,
          items: [
            expect.objectContaining({
              _id: 'hero-1',
              offer_id: 'offer-hero-1',
              custom_title: 'Original title',
              sort_order: 5,
            }),
          ],
        }),
      );

      const onlyTitle = await port.updateItem('hero_banner', 'hero-1', {
        custom_title: 'Edited title',
      });
      expectPlainRow(onlyTitle);
      expect(onlyTitle).toEqual(
        expect.objectContaining({
          __v: 2,
          items: [
            expect.objectContaining({
              _id: 'hero-1',
              offer_id: 'offer-hero-1',
              custom_title: 'Edited title',
              sort_order: 5,
            }),
          ],
        }),
      );

      await expect(
        port.updateItem('hero_banner', 'missing-item', { sort_order: 1 }),
      ).resolves.toBeNull();
    });

    it('removeItem removes a matching item and still stamps updatedAt on an unknown item without bumping version', async () => {
      await h.store({
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 1,
        is_active: true,
        items: [
          {
            _id: 'hero-1',
            offer_id: 'offer-hero-1',
            custom_title: 'Hero one',
            sort_order: 0,
          },
          {
            _id: 'hero-2',
            offer_id: 'offer-hero-2',
            custom_title: 'Hero two',
            sort_order: 1,
          },
        ],
        createdAt: T0,
        updatedAt: T0,
        __v: 1,
      });
      const port = h.port();

      const removed = await port.removeItem('hero_banner', 'hero-2');
      expectPlainRow(removed);
      expectPlainRow(removed?.items);
      expect(removed?.__v).toBe(1);
      expect(removed?.items).toEqual([
        expect.objectContaining({
          _id: 'hero-1',
          offer_id: 'offer-hero-1',
          custom_title: 'Hero one',
          sort_order: 0,
        }),
      ]);

      if (!(removed?.updatedAt instanceof Date)) {
        throw new Error('removeItem did not stamp updatedAt');
      }
      const firstUpdateAt = removed.updatedAt.getTime();
      expect(firstUpdateAt).toBeGreaterThan(T0.getTime());

      // Removing an unknown item still returns the section with a fresh updatedAt.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const unknown = await port.removeItem('hero_banner', 'missing-item');
      expectPlainRow(unknown);
      expect(unknown?.__v).toBe(1);
      expect(unknown?.items).toHaveLength(1);
      if (!(unknown?.updatedAt instanceof Date)) {
        throw new Error(
          'removeItem did not stamp updatedAt for an unknown item',
        );
      }
      expect(unknown.updatedAt.getTime()).toBeGreaterThan(firstUpdateAt);

      await expect(
        port.removeItem('no-such-section', 'hero-1'),
      ).resolves.toBeNull();
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.listSections()).rejects.toThrow();
      await expect(port.findByType('hero_banner')).rejects.toThrow();
      await expect(
        port.findByTypeAndItem('hero_banner', 'hero-1'),
      ).rejects.toThrow();
      await expect(
        port.replaceItems('6557d1000000000000000001', 0, []),
      ).rejects.toThrow();
      await expect(
        port.addItem('hero_banner', { offer_id: 'offer-1' }),
      ).rejects.toThrow();
      await expect(
        port.updateItem('hero_banner', 'hero-1', { sort_order: 1 }),
      ).rejects.toThrow();
      await expect(port.removeItem('hero_banner', 'hero-1')).rejects.toThrow();
    });
  });
}
