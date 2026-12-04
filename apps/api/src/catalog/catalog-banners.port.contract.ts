import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CatalogBannersPort } from './catalog-banners.port';

/**
 * The contract every `CatalogBannersPort` adapter keeps (#6464 Part K1). The
 * MongoDB adapter runs it on a real replica set and over the fake store; a
 * Postgres adapter runs the same suite, so they cannot drift. It pins what
 * the banner routes rely on and a recording cannot see on its own: which
 * banners each list returns, at which schedule bounds and in which order;
 * that a read answers the row as stored, with no default filled in; the
 * schema's rules on a create; that an update creates nothing; and that a
 * store failure throws.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
export interface CatalogBannersContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CatalogBannersPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): CatalogBannersPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these banners as given, outside the port. */
  storeBanners(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Every stored banner, read outside the port, in ascending id order. */
  storedBanners(): Promise<Array<Record<string, unknown>>>;
}

const id = (n: number) =>
  new Types.ObjectId(`64640b100000000000000${String(n).padStart(3, '0')}`);

const NOW = new Date('2099-04-05T04:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const DAY = 24 * 60 * 60 * 1000;

type StoredBanner = Record<string, unknown> & { _id: Types.ObjectId };

/** A stored banner with only the fields given (and the required ones). */
function banner(n: number, fields: Record<string, unknown> = {}): StoredBanner {
  return {
    _id: id(n),
    title: `Banner ${n}`,
    image_url: `https://media.example.invalid/${n}.webp`,
    placement: 'home_hero',
    ...fields,
  };
}

/** A published banner with every field the schema stores. */
function fullBanner(
  n: number,
  fields: Record<string, unknown> = {},
): StoredBanner {
  return banner(n, {
    subtitle: `Subtitle ${n}`,
    image_alt: `Alt ${n}`,
    locale: 'all',
    device: 'all',
    cta_type: 'url',
    cta_value: 'https://example.invalid/',
    priority: 5,
    status: 'published',
    starts_at: at(-DAY),
    ends_at: at(DAY),
    created_by: 'creator@example.invalid',
    updated_by: 'editor@example.invalid',
    createdAt: new Date('2099-01-01T00:00:00.000Z'),
    updatedAt: new Date('2099-02-01T00:00:00.000Z'),
    __v: 0,
    ...fields,
  });
}

const ids = (rows: ReadonlyArray<{ _id: unknown }>) =>
  rows.map((row) => String(row._id));

/** A row without `updatedAt`, which the store stamps on a write. */
function withoutUpdatedAt(row: object) {
  const { updatedAt: _updatedAt, ...rest } = row as Record<string, unknown>;
  return rest;
}

export function describeCatalogBannersPortContract(
  name: string,
  makeHarness: () => CatalogBannersContractHarness,
): void {
  describe(`CatalogBannersPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    describe('listPublished', () => {
      it('reads published banners only, never a draft or an archived one', async () => {
        await h.storeBanners(
          banner(1, { status: 'draft' }),
          banner(2, { status: 'archived' }),
          banner(3),
          banner(4, { status: 'published' }),
        );

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        expect(ids(rows)).toEqual([String(id(4))]);
      });

      it('reads a banner whose schedule holds at now, its bounds included, and none outside it', async () => {
        await h.storeBanners(
          banner(1, { status: 'published', starts_at: at(1) }),
          banner(2, { status: 'published', ends_at: at(-1) }),
          banner(3, {
            status: 'published',
            starts_at: at(-2 * DAY),
            ends_at: at(-DAY),
          }),
          banner(4, { status: 'published', priority: 4 }),
          banner(5, { status: 'published', priority: 3, starts_at: NOW }),
          banner(6, { status: 'published', priority: 2, ends_at: NOW }),
          banner(7, {
            status: 'published',
            priority: 1,
            starts_at: at(-DAY),
            ends_at: at(DAY),
          }),
          banner(8, { status: 'published', starts_at: null }),
          banner(9, { status: 'published', ends_at: null }),
        );

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        // A stored null start or end is no open bound: it neither exists
        // missing nor compares with a date.
        expect(ids(rows)).toEqual([4, 5, 6, 7].map((n) => String(id(n))));
      });

      it('reads the placement asked for only, and every placement when none is asked for', async () => {
        await h.storeBanners(
          banner(1, { status: 'published', placement: 'modal', priority: 2 }),
          banner(2, { status: 'published', placement: 'home_grid' }),
        );

        await expect(
          port().listPublished({ now: NOW, placement: 'home_grid', limit: 10 }),
        ).resolves.toEqual([
          { ...banner(2, { status: 'published', placement: 'home_grid' }) },
        ]);
        expect(
          ids(await port().listPublished({ now: NOW, limit: 10 })),
        ).toEqual([String(id(1)), String(id(2))]);
      });

      it("reads a locale's banners and the banners for all, never another locale's or one with no locale", async () => {
        await h.storeBanners(
          banner(1, { status: 'published', locale: 'en', priority: 9 }),
          banner(2, { status: 'published', priority: 8 }),
          banner(3, { status: 'published', locale: 'all', priority: 2 }),
          banner(4, { status: 'published', locale: 'th', priority: 1 }),
        );

        expect(
          ids(
            await port().listPublished({ now: NOW, locale: 'th', limit: 10 }),
          ),
        ).toEqual([String(id(3)), String(id(4))]);
        expect(
          ids(await port().listPublished({ now: NOW, limit: 10 })),
        ).toEqual([1, 2, 3, 4].map((n) => String(id(n))));
      });

      it('orders by priority, highest first, then the most recently created, and stops at the limit', async () => {
        const created = (day: number) =>
          new Date(`2099-01-0${day}T00:00:00.000Z`);
        await h.storeBanners(
          banner(1, {
            status: 'published',
            priority: 1,
            createdAt: created(9),
          }),
          banner(2, {
            status: 'published',
            priority: 5,
            createdAt: created(1),
          }),
          banner(3, {
            status: 'published',
            priority: 5,
            createdAt: created(3),
          }),
          banner(4, { status: 'published', createdAt: created(8) }),
          banner(5, {
            status: 'published',
            priority: 7,
            createdAt: created(2),
          }),
        );

        expect(
          ids(await port().listPublished({ now: NOW, limit: 10 })),
        ).toEqual([5, 3, 2, 1, 4].map((n) => String(id(n))));
        expect(ids(await port().listPublished({ now: NOW, limit: 3 }))).toEqual(
          [5, 3, 2].map((n) => String(id(n))),
        );
      });

      it('answers each row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullBanner(2, { legacy_field: 'kept' });
        const bare = banner(3, { status: 'published', priority: 1 });
        await h.storeBanners(full, bare);

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        expect(rows).toEqual([full, bare]);
        expect(Object.keys(rows[1]!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow(rows);
      });

      it('throws when the store fails', async () => {
        await h.storeBanners(banner(2, { status: 'published' }));

        await expect(
          port().listPublished({ now: NOW, limit: 10 }),
        ).resolves.toHaveLength(1);
        await expect(
          h.brokenPort().listPublished({ now: NOW, limit: 10 }),
        ).rejects.toThrow();
      });
    });

    describe('listForAdmin', () => {
      it('reads banners of every status and schedule, the most recently updated first, and stops at the limit', async () => {
        const updated = (day: number) =>
          new Date(`2099-03-0${day}T00:00:00.000Z`);
        await h.storeBanners(
          banner(1, { status: 'draft', updatedAt: updated(2) }),
          banner(2, { status: 'archived', updatedAt: updated(5) }),
          banner(3, {
            status: 'published',
            ends_at: at(-DAY),
            updatedAt: updated(9),
          }),
          banner(4, { updatedAt: updated(1) }),
        );

        expect(ids(await port().listForAdmin({ limit: 10 }))).toEqual(
          [3, 2, 1, 4].map((n) => String(id(n))),
        );
        expect(ids(await port().listForAdmin({ limit: 2 }))).toEqual(
          [3, 2].map((n) => String(id(n))),
        );
      });

      it('reads the placement asked for only', async () => {
        await h.storeBanners(
          banner(1, { placement: 'modal', updatedAt: at(DAY) }),
          banner(2, { placement: 'shop_list', updatedAt: at(0) }),
        );

        expect(
          ids(await port().listForAdmin({ placement: 'shop_list', limit: 10 })),
        ).toEqual([String(id(2))]);
      });

      it('answers each row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullBanner(2, {
          legacy_field: 'kept',
          updatedAt: at(DAY),
        });
        const bare = banner(3, { updatedAt: at(0) });
        await h.storeBanners(full, bare);

        const rows = await port().listForAdmin({ limit: 10 });

        expect(rows).toEqual([full, bare]);
        expect(Object.keys(rows[1]!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow(rows);
      });

      it('throws when the store fails', async () => {
        await h.storeBanners(banner(2));

        await expect(port().listForAdmin({ limit: 10 })).resolves.toHaveLength(
          1,
        );
        await expect(
          h.brokenPort().listForAdmin({ limit: 10 }),
        ).rejects.toThrow();
      });
    });

    describe('create', () => {
      it("stores the banner with the schema's defaults and trimmed text, and answers it as stored, as a plain row", async () => {
        await h.storeBanners(banner(1));

        const created = await port().create({
          title: '  New tea banner  ',
          image_url: ' https://media.example.invalid/new.webp ',
          placement: 'home_hero',
          created_by: 'admin@example.invalid',
          starts_at: undefined,
        });

        expectPlainRow(created);
        expect(created._id).toBeInstanceOf(Types.ObjectId);
        expect(created.createdAt).toBeInstanceOf(Date);
        expect(created.updatedAt).toEqual(created.createdAt);
        expect(created).toEqual({
          _id: created._id,
          title: 'New tea banner',
          image_url: 'https://media.example.invalid/new.webp',
          placement: 'home_hero',
          locale: 'all',
          device: 'all',
          cta_type: 'none',
          priority: 0,
          status: 'draft',
          created_by: 'admin@example.invalid',
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
          __v: 0,
        });
        expect(await h.storedBanners()).toEqual([banner(1), created]);
      });

      it('stores every field given, the schedule as dates', async () => {
        const fields = {
          title: 'Full',
          subtitle: 'Sub',
          image_url: 'https://media.example.invalid/full.webp',
          image_alt: 'Alt',
          placement: 'modal' as const,
          locale: 'th',
          device: 'mobile' as const,
          cta_type: 'url' as const,
          cta_value: 'https://example.invalid/',
          priority: 3,
          status: 'published' as const,
          starts_at: at(-DAY),
          ends_at: at(DAY),
          created_by: 'creator@example.invalid',
          updated_by: 'editor@example.invalid',
        };

        const created = await port().create(fields);

        expect(created).toEqual({
          _id: created._id,
          ...fields,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
          __v: 0,
        });
        expect(await h.storedBanners()).toEqual([created]);
      });

      it.each([
        ['with no title', { title: undefined }],
        ['with a placement outside the list', { placement: 'footer' }],
        ['with a negative priority', { priority: -1 }],
        ['with a status outside the list', { status: 'live' }],
        ['with a title over 140 characters', { title: 'x'.repeat(141) }],
      ])(
        'refuses a banner %s with a throw and stores nothing',
        async (_, bad) => {
          await h.storeBanners(banner(1));
          const good = {
            title: 'Good',
            image_url: 'https://media.example.invalid/good.webp',
            placement: 'home_hero' as const,
          };
          await expect(port().create(good)).resolves.toMatchObject(good);
          await h.reset();
          await h.storeBanners(banner(1));

          await expect(
            port().create({ ...good, ...bad } as never),
          ).rejects.toThrow();
          expect(await h.storedBanners()).toEqual([banner(1)]);
        },
      );

      it('throws when the store fails', async () => {
        const good = {
          title: 'Good',
          image_url: 'https://media.example.invalid/good.webp',
          placement: 'home_hero' as const,
        };
        await expect(port().create(good)).resolves.toMatchObject(good);

        await expect(h.brokenPort().create(good)).rejects.toThrow();
      });
    });

    describe('update', () => {
      it('sets the changes and updatedAt on that banner only, and answers the row after the write, as a plain row', async () => {
        const decoy = fullBanner(1);
        const target = fullBanner(2, { legacy_field: 'kept' });
        await h.storeBanners(decoy, target);

        const updated = await port().update(id(2), {
          priority: 25,
          status: 'archived',
          updated_by: 'admin@example.invalid',
        });

        expectPlainRow(updated);
        const after = {
          ...target,
          priority: 25,
          status: 'archived',
          updated_by: 'admin@example.invalid',
        };
        expect(withoutUpdatedAt(updated!)).toEqual(withoutUpdatedAt(after));
        expect(updated!.updatedAt).toBeInstanceOf(Date);
        expect(updated!.updatedAt).not.toEqual(target.updatedAt);
        expect(await h.storedBanners()).toEqual([decoy, updated]);
      });

      it('writes no field whose change is undefined', async () => {
        const target = fullBanner(2);
        await h.storeBanners(target);

        const updated = await port().update(id(2), {
          updated_by: undefined,
          title: 'Renamed',
        });

        expect(withoutUpdatedAt(updated!)).toEqual(
          withoutUpdatedAt({ ...target, title: 'Renamed' }),
        );
        expect((await h.storedBanners()).map(withoutUpdatedAt)).toEqual([
          withoutUpdatedAt({ ...target, title: 'Renamed' }),
        ]);
      });

      it('answers the row as stored, no default filled in for a field it lacks', async () => {
        await h.storeBanners(banner(2));

        const updated = await port().update(id(2), { priority: 4 });

        expect(Object.keys(updated!).sort()).toEqual(
          [...Object.keys(banner(2)), 'priority', 'updatedAt'].sort(),
        );
      });

      it('answers null for an id no banner has, and stores nothing', async () => {
        await h.storeBanners(banner(1));

        await expect(
          port().update(id(9), { priority: 3, status: 'published' }),
        ).resolves.toBeNull();
        expect(await h.storedBanners()).toEqual([banner(1)]);
      });

      it('throws when the store fails', async () => {
        await h.storeBanners(banner(2));

        await expect(
          port().update(id(2), { priority: 3 }),
        ).resolves.toMatchObject({ priority: 3 });
        await expect(
          h.brokenPort().update(id(2), { priority: 4 }),
        ).rejects.toThrow();
      });
    });
  });
}
