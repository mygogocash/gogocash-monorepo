import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandReadContractHarness } from './brand-read.port.contract';

/**
 * The admin brand detail's and the public variant resolver's reads of
 * `BrandReadPort` (#6464 Part 7), part of `describeBrandReadPortContract`,
 * so every adapter that runs the brand read contract runs these. They pin
 * what `BrandService.findOne`, `resolveVariant` and `resolveRoutedVariant`
 * rely on: which brand, programs and routes each read returns, the slug
 * rules, the live-program rule, the route orders, rows as stored, and store
 * errors.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
const id = (n: number) =>
  new Types.ObjectId(`64640700000000000000${String(n).padStart(4, '0')}`);

const BRAND = id(1);
const OTHER = id(2);

function byId<T extends { _id: unknown }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

let nextOfferId = 1;

/** A program row with a unique `offer_id`. */
function program(fields: Record<string, unknown>): Record<string, unknown> {
  nextOfferId += 1;
  return { offer_id: 6_464_700 + nextOfferId, ...fields };
}

const at = (minute: number) => new Date(Date.UTC(2026, 10, 15, 5, minute, 0));

/** A route row; each test keeps (brand, country, integration) unique. */
function route(fields: Record<string, unknown>): Record<string, unknown> {
  return { priority: 100, enabled: true, ...fields };
}

export function describeBrandDetailReads(h: BrandReadContractHarness): void {
  const port = () => h.port();

  describe('admin brand detail and public resolver (#6464 Part 7)', () => {
    describe('findBrandDetail', () => {
      it('reads the whole stored row of that brand, disabled or not, and no other brand', async () => {
        const target = {
          _id: BRAND,
          brand_name: 'Target',
          brand_slug: 'target',
          former_slugs: ['old-target'],
          disabled: true,
          is_global: false,
          default_country: 'Thailand',
          route_mode: 'route-priority',
          countries: ['TH'],
          createdAt: at(1),
        };
        await h.storeBrands(
          { _id: OTHER, brand_name: 'Decoy', brand_slug: 'decoy' },
          target,
        );

        const row = await port().findBrandDetail(BRAND);

        expect(row).toEqual(target);
        expectPlainRow(row);
      });

      it('reads the row as stored: a bare brand has only its stored fields, no default filled in', async () => {
        await h.storeBrands(
          { _id: OTHER, brand_name: 'Decoy', disabled: false },
          { _id: BRAND, brand_name: 'Bare' },
        );

        await expect(port().findBrandDetail(BRAND)).resolves.toEqual({
          _id: BRAND,
          brand_name: 'Bare',
        });
      });

      it('answers null when no brand has that id', async () => {
        await h.storeBrands({ _id: OTHER, brand_name: 'Decoy' });

        await expect(port().findBrandDetail(BRAND)).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeBrands({ _id: BRAND, brand_name: 'Target' });

        await expect(port().findBrandDetail(BRAND)).resolves.toMatchObject({
          _id: BRAND,
        });
        await expect(h.brokenPort().findBrandDetail(BRAND)).rejects.toThrow();
      });
    });

    describe('listBrandPrograms', () => {
      it("reads every program of the brand, live or not, as whole stored rows, and no other brand's", async () => {
        const live = program({
          _id: id(11),
          brand_id: BRAND,
          offer_name: 'Live',
          countries_iso: ['TH'],
          tracking_link: 'https://shop.example/live',
        });
        const disabled = program({
          _id: id(12),
          brand_id: BRAND,
          disabled: true,
        });
        const pending = program({
          _id: id(13),
          brand_id: BRAND,
          status: 'pending_review',
          cashback_allowed: false,
        });
        await h.storePrograms(
          program({ _id: id(10), brand_id: OTHER, offer_name: 'Decoy' }),
          program({ _id: id(14), offer_name: 'No brand' }),
          live,
          disabled,
          pending,
        );

        const rows = await port().listBrandPrograms(BRAND);

        expect(byId(rows)).toEqual([live, disabled, pending]);
        expectPlainRow(rows);
      });

      it('answers an empty list when the brand has no program', async () => {
        await h.storePrograms(program({ _id: id(10), brand_id: OTHER }));

        await expect(port().listBrandPrograms(BRAND)).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms(program({ _id: id(11), brand_id: BRAND }));

        await expect(port().listBrandPrograms(BRAND)).resolves.toHaveLength(1);
        await expect(h.brokenPort().listBrandPrograms(BRAND)).rejects.toThrow();
      });
    });

    describe('listBrandRoutes', () => {
      it("reads every route of the brand, enabled or not, by country, then priority, then createdAt, and no other brand's", async () => {
        const vnLate = route({
          _id: id(21),
          brand_id: BRAND,
          integration_id: id(11),
          country: 'VN',
          priority: 1,
          createdAt: at(9),
        });
        const thSecond = route({
          _id: id(22),
          brand_id: BRAND,
          integration_id: id(12),
          country: 'TH',
          priority: 5,
          enabled: false,
          createdAt: at(2),
        });
        const thFirstLater = route({
          _id: id(23),
          brand_id: BRAND,
          integration_id: id(13),
          country: 'TH',
          priority: 1,
          createdAt: at(8),
        });
        const thFirstEarlier = route({
          _id: id(24),
          brand_id: BRAND,
          integration_id: id(14),
          country: 'TH',
          priority: 1,
          createdAt: at(3),
        });
        const international = route({
          _id: id(25),
          brand_id: BRAND,
          integration_id: id(15),
          country: 'International',
          priority: 50,
          createdAt: at(1),
        });
        await h.storeRoutes(
          route({
            _id: id(20),
            brand_id: OTHER,
            integration_id: id(10),
            country: 'AA',
            priority: 0,
            createdAt: at(0),
          }),
          vnLate,
          thSecond,
          thFirstLater,
          thFirstEarlier,
          international,
        );

        const rows = await port().listBrandRoutes(BRAND);

        expect(rows).toEqual([
          international,
          thFirstEarlier,
          thFirstLater,
          thSecond,
          vnLate,
        ]);
        expectPlainRow(rows);
      });

      it('answers an empty list when the brand has no route', async () => {
        await h.storeRoutes(
          route({ _id: id(20), brand_id: OTHER, integration_id: id(10) }),
        );

        await expect(port().listBrandRoutes(BRAND)).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storeRoutes(
          route({
            _id: id(21),
            brand_id: BRAND,
            integration_id: id(11),
            country: 'TH',
          }),
        );

        await expect(port().listBrandRoutes(BRAND)).resolves.toHaveLength(1);
        await expect(h.brokenPort().listBrandRoutes(BRAND)).rejects.toThrow();
      });
    });

    describe('findEnabledBrandBySlug', () => {
      it('finds the brand stored with disabled: false by its brand slug, past a disabled brand and a brand without disabled stored first', async () => {
        // The brand slug index is unique, so the decoys hold the slug as a
        // former slug.
        const target = {
          _id: id(3),
          brand_name: 'Alpha',
          brand_slug: 'alpha',
          disabled: false,
          route_mode: 'legacy',
          default_country: 'Thailand',
        };
        await h.storeBrands(
          {
            _id: id(1),
            brand_name: 'Off',
            former_slugs: ['alpha'],
            disabled: true,
          },
          { _id: id(2), brand_name: 'Legacy', former_slugs: ['alpha'] },
          target,
        );

        const row = await port().findEnabledBrandBySlug('alpha');

        expect(row).toEqual(target);
        expectPlainRow(row);
      });

      it('finds a brand by a former slug, compared as given', async () => {
        const target = {
          _id: BRAND,
          brand_name: 'Renamed',
          brand_slug: 'renamed',
          former_slugs: ['old-name', 'Mixed-Case'],
          disabled: false,
        };
        await h.storeBrands(
          {
            _id: OTHER,
            brand_name: 'Decoy',
            brand_slug: 'decoy',
            former_slugs: ['other-old'],
            disabled: false,
          },
          target,
        );

        await expect(
          port().findEnabledBrandBySlug('old-name'),
        ).resolves.toEqual(target);
        await expect(
          port().findEnabledBrandBySlug('Mixed-Case'),
        ).resolves.toEqual(target);
        await expect(
          port().findEnabledBrandBySlug('OLD-NAME'),
        ).resolves.toBeNull();
      });

      it('reads the slug asked about trimmed and lower-cased for the brand slug', async () => {
        const target = {
          _id: BRAND,
          brand_name: 'Alpha',
          brand_slug: 'alpha-shop',
          disabled: false,
        };
        await h.storeBrands(
          {
            _id: OTHER,
            brand_name: 'Decoy',
            brand_slug: 'beta-shop',
            disabled: false,
          },
          target,
        );

        await expect(
          port().findEnabledBrandBySlug(' Alpha-Shop '),
        ).resolves.toEqual(target);
      });

      it('answers null when no enabled brand holds the slug', async () => {
        await h.storeBrands(
          { _id: OTHER, brand_slug: 'gone', disabled: true },
          { _id: BRAND, brand_slug: 'kept', disabled: false },
        );

        await expect(port().findEnabledBrandBySlug('gone')).resolves.toBeNull();
        await expect(
          port().findEnabledBrandBySlug('missing'),
        ).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeBrands({
          _id: BRAND,
          brand_slug: 'alpha',
          disabled: false,
        });

        await expect(
          port().findEnabledBrandBySlug('alpha'),
        ).resolves.toMatchObject({ _id: BRAND });
        await expect(
          h.brokenPort().findEnabledBrandBySlug('alpha'),
        ).rejects.toThrow();
      });
    });

    describe('listLiveBrandPrograms', () => {
      it("reads the brand's live programs only, as whole stored rows: a field that is not stored passes", async () => {
        const legacy = program({
          _id: id(11),
          brand_id: BRAND,
          offer_name: 'Legacy',
        });
        const approved = program({
          _id: id(12),
          brand_id: BRAND,
          offer_name: 'Approved',
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['TH'],
        });
        await h.storePrograms(
          program({ _id: id(10), brand_id: OTHER, offer_name: 'Other brand' }),
          program({ _id: id(13), brand_id: BRAND, disabled: true }),
          program({ _id: id(14), brand_id: BRAND, status: 'pending_review' }),
          program({ _id: id(15), brand_id: BRAND, status: 'rejected' }),
          program({
            _id: id(16),
            brand_id: BRAND,
            partner_availability: 'unavailable',
          }),
          program({ _id: id(17), brand_id: BRAND, cashback_allowed: false }),
          legacy,
          approved,
        );

        const rows = await port().listLiveBrandPrograms(BRAND);

        expect(byId(rows)).toEqual([legacy, approved]);
        expectPlainRow(rows);
      });

      it('answers an empty list when the brand has no live program', async () => {
        await h.storePrograms(
          program({ _id: id(10), brand_id: OTHER }),
          program({ _id: id(11), brand_id: BRAND, disabled: true }),
        );

        await expect(port().listLiveBrandPrograms(BRAND)).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms(program({ _id: id(11), brand_id: BRAND }));

        await expect(port().listLiveBrandPrograms(BRAND)).resolves.toHaveLength(
          1,
        );
        await expect(
          h.brokenPort().listLiveBrandPrograms(BRAND),
        ).rejects.toThrow();
      });
    });

    describe('listEnabledBrandRoutes', () => {
      it("reads the brand's routes stored with enabled: true, by priority, then createdAt, as whole stored rows", async () => {
        const vnFirst = route({
          _id: id(21),
          brand_id: BRAND,
          integration_id: id(11),
          country: 'VN',
          priority: 1,
          createdAt: at(9),
        });
        const thLater = route({
          _id: id(22),
          brand_id: BRAND,
          integration_id: id(12),
          country: 'TH',
          priority: 2,
          createdAt: at(8),
        });
        // Ties on priority with another country: neither the stored order nor
        // the resolver index's country order puts it before thLater.
        const vnEarlier = route({
          _id: id(23),
          brand_id: BRAND,
          integration_id: id(13),
          country: 'VN',
          priority: 2,
          createdAt: at(3),
        });
        const withoutEnabled = {
          _id: id(24),
          brand_id: BRAND,
          integration_id: id(14),
          country: 'TH',
          priority: 0,
          createdAt: at(0),
        };
        await h.storeRoutes(
          route({
            _id: id(20),
            brand_id: OTHER,
            integration_id: id(10),
            country: 'TH',
            priority: 0,
            createdAt: at(0),
          }),
          route({
            _id: id(25),
            brand_id: BRAND,
            integration_id: id(15),
            country: 'TH',
            priority: 0,
            enabled: false,
            createdAt: at(0),
          }),
          withoutEnabled,
          thLater,
          vnFirst,
          vnEarlier,
        );

        const rows = await port().listEnabledBrandRoutes(BRAND);

        expect(rows).toEqual([vnFirst, vnEarlier, thLater]);
        expectPlainRow(rows);
      });

      it('answers an empty list when the brand has no enabled route', async () => {
        await h.storeRoutes(
          route({
            _id: id(21),
            brand_id: BRAND,
            integration_id: id(11),
            country: 'TH',
            enabled: false,
          }),
        );

        await expect(port().listEnabledBrandRoutes(BRAND)).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storeRoutes(
          route({
            _id: id(21),
            brand_id: BRAND,
            integration_id: id(11),
            country: 'TH',
          }),
        );

        await expect(
          port().listEnabledBrandRoutes(BRAND),
        ).resolves.toHaveLength(1);
        await expect(
          h.brokenPort().listEnabledBrandRoutes(BRAND),
        ).rejects.toThrow();
      });
    });

    describe('listLiveBrandProgramsByIds', () => {
      it('reads the live programs of the brand among those ids, as whole stored rows', async () => {
        const wanted = program({
          _id: id(11),
          brand_id: BRAND,
          offer_name: 'Wanted',
          status: 'approved',
        });
        const legacy = program({
          _id: id(12),
          brand_id: BRAND,
          offer_name: 'Legacy',
        });
        await h.storePrograms(
          program({ _id: id(10), brand_id: OTHER, offer_name: 'Other brand' }),
          program({ _id: id(13), brand_id: BRAND, disabled: true }),
          program({ _id: id(14), brand_id: BRAND, cashback_allowed: false }),
          program({ _id: id(15), brand_id: BRAND, offer_name: 'Not asked' }),
          wanted,
          legacy,
        );

        const rows = await port().listLiveBrandProgramsByIds(BRAND, [
          id(10),
          id(11),
          id(12),
          id(13),
          id(14),
          id(16),
        ]);

        expect(byId(rows)).toEqual([wanted, legacy]);
        expectPlainRow(rows);
      });

      it('answers an empty list for an empty id list', async () => {
        await h.storePrograms(program({ _id: id(11), brand_id: BRAND }));

        await expect(
          port().listLiveBrandProgramsByIds(BRAND, []),
        ).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await h.storePrograms(program({ _id: id(11), brand_id: BRAND }));

        await expect(
          port().listLiveBrandProgramsByIds(BRAND, [id(11)]),
        ).resolves.toHaveLength(1);
        await expect(
          h.brokenPort().listLiveBrandProgramsByIds(BRAND, [id(11)]),
        ).rejects.toThrow();
      });
    });
  });
}
