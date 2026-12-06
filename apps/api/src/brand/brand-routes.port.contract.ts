import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandRoutesPort } from './brand-routes.port';

/**
 * The brand routes port's contract (#6464 Parts 8 and 9): what every adapter of
 * `BrandRoutesPort` keeps, written against the port only. It runs on a real
 * replica set (`brand-routes.port.contract.mongo.spec.ts`) and on the
 * in-memory stand-in (`brand-routes.port.contract.fake.spec.ts`, which CI
 * runs).
 *
 * - **`isProgramOfBrand`:** true only for a program of that brand; a program
 *   of another brand and an id between two stored ones are false.
 * - **`upsertRoute`:** a new key stores one route with the key, the settings,
 *   the write time and `__v` 0, answered as stored; a stored key gets the settings
 *   and a new `updatedAt`, keeps its other fields, and is answered after the
 *   write; routes that share two of the key's three fields are untouched;
 *   concurrent saves of one new key store one route. In a run the write is
 *   stored when the run commits, unseen outside it before, and gone when
 *   the run fails.
 * - **`setRoutePriorityMode`:** that brand only gets `route-priority` and a
 *   new `updatedAt`; an id no brand has writes and stores nothing; in a run
 *   the change is unseen outside before the commit and gone when the run
 *   fails.
 * - **`findRouteModeOfBrand` (Part 9):** that brand only, with its id and
 *   route mode and no other field; a brand without a stored mode answers
 *   its id only; null for an id between two stored ones; in a run it sees
 *   the mode the run wrote, and outside it the stored one.
 * - **`listLiveProgramCountries` (Part 9):** the brand's programs stored
 *   with `disabled` false, a status other than `pending_review` and
 *   `rejected` (or none) and an availability other than `unavailable` (or
 *   none), each with its id and countries only; a program with no stored
 *   `disabled` and programs of other brands are not listed; in a run it
 *   sees countries the run wrote.
 * - **`addRouteIfMissing` (Part 9):** a new key stores one route with the
 *   key, the settings, the write time and `__v` 0; a stored key keeps its
 *   settings and other fields, and only its `updatedAt` moves; other routes
 *   are untouched; concurrent calls for one new key store one route; in a
 *   run the write is stored on commit, unseen before it, and gone when the
 *   run fails.
 * - **`listEnabledRouteCountries` (Part 9):** the enabled routes of that
 *   brand and program, each with its id and country as stored and no other
 *   field; a disabled route and routes of another brand or program are not
 *   listed; in a run it sees routes the run wrote.
 * - **`mirrorProgramCountries` (Part 9):** that program of that brand only
 *   gets the countries, their tokens and a new `updatedAt`; a program of
 *   another brand and an id no program has write and store nothing; in a
 *   run the change is unseen outside before the commit and gone when the
 *   run fails.
 * - **A store failure throws:** every method rejects with the store's error
 *   against the broken store; none answers false, null or an empty list.
 *
 * The clock is frozen, so the write time is known on every store. A contract
 * never names a store's error class: the harness says which error is which.
 */

type Row = Record<string, unknown>;

export type BrandRoutesHarness = {
  port: () => BrandRoutesPort;
  transactions: () => TransactionPort;
  reset: () => Promise<void>;
  /** Stores rows outside the port, in this order (each names its `_id`). */
  insert: (rows: {
    brands?: Row[];
    offers?: Row[];
    routes?: Row[];
  }) => Promise<void>;
  /** Every stored brand, offer or route, as stored, in `_id` order. */
  stored: (collection: 'brands' | 'offers' | 'routes') => Promise<Row[]>;
  /** The store's id for 24 hex characters. */
  idOf: (hex: string) => unknown;
  /** The port over stores whose every read fails and every write is refused. */
  brokenPort: () => BrandRoutesPort;
  isStoreDownError: (error: unknown) => boolean;
};

/** The frozen clock: every write in the contract happens at this time. */
const WRITTEN_AT = new Date('2026-12-06T04:05:06.007Z');
/** The time stored on rows written outside the port. */
const STAMPED_AT = new Date('2026-12-01T08:09:10.011Z');

const ID = {
  brand: '646408c0ffee000000000002',
  brandBelow: '646408c0ffee000000000001',
  brandAbove: '646408c0ffee000000000003',
  brandBetween: '646408c0ffee000000000004',
  program: '646408c0ffee0000000000b2',
  programBelow: '646408c0ffee0000000000b1',
  programAbove: '646408c0ffee0000000000b3',
  programBetween: '646408c0ffee0000000000b4',
  route: '646408c0ffee0000000000c2',
  routeBelow: '646408c0ffee0000000000c1',
  routeAbove: '646408c0ffee0000000000c3',
  routeOtherBrand: '646408c0ffee0000000000c4',
  routeSpaced: '646408c0ffee0000000000c5',
  // Part 9: one decoy program for each clause of "live".
  programNoStatus: '646408c0ffee0000000000b5',
  programNoCountries: '646408c0ffee0000000000b6',
  programDisabled: '646408c0ffee0000000000b7',
  programNoDisabled: '646408c0ffee0000000000b8',
  programPending: '646408c0ffee0000000000b9',
  programRejected: '646408c0ffee0000000000ba',
  programUnavailable: '646408c0ffee0000000000bb',
};

/** The settings the legacy-coverage backfill gives a route it adds. */
const LEGACY_SETTINGS = { priority: 1000, enabled: true };

/** A stored brand, written outside the port. */
function storedBrand(id: unknown, slug: string, extra: Row = {}): Row {
  return {
    _id: id,
    brand_name: `Stored ${slug}`,
    brand_slug: slug,
    default_country: 'TH',
    is_global: false,
    categories: [],
    disabled: false,
    route_mode: 'legacy',
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
  };
}

/** A stored program (offer), written outside the port. */
function storedProgram(id: unknown, brandId: unknown): Row {
  return {
    _id: id,
    brand_id: brandId,
    offer_name: `Program ${String(id)}`,
    // offers' unique key is (source, offer_id): each program has its own.
    source: 'manual',
    offer_id: `contract-${String(id)}`,
    countries: 'Thailand',
    disabled: false,
  };
}

/** A stored route, written outside the port. */
function storedRoute(
  id: unknown,
  brandId: unknown,
  programId: unknown,
  country: string,
  extra: Row = {},
): Row {
  return {
    _id: id,
    brand_id: brandId,
    integration_id: programId,
    country,
    priority: 100,
    enabled: true,
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
  };
}

/**
 * Settles `promise` and returns what it rejected with. A promise that
 * fulfils fails here, so an adapter that swallows the error cannot pass.
 */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => {
      throw new Error(
        `expected a rejection, got ${String(JSON.stringify(value)).slice(0, 200)}`,
      );
    },
    (error: unknown) => error,
  );
}

export function describeBrandRoutesPortContract(
  name: string,
  harness: () => BrandRoutesHarness,
): void {
  describe(`BrandRoutesPort contract: ${name}`, () => {
    let h: BrandRoutesHarness;

    beforeEach(async () => {
      h = harness();
      jest.useFakeTimers({
        now: WRITTEN_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      await h.reset();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const id = (key: keyof typeof ID) => h.idOf(ID[key]) as never;
    const keyOf = (country: string) => ({
      brandId: id('brand'),
      programId: id('program'),
      country,
    });

    /**
     * Routes that share two of the key's three fields (brand and program,
     * brand and country, program and country), around the key's own id.
     */
    const seedRouteDecoys = async () => {
      await h.insert({
        routes: [
          storedRoute(
            h.idOf(ID.routeBelow),
            h.idOf(ID.brand),
            h.idOf(ID.program),
            'Vietnam',
            { priority: 7 },
          ),
          storedRoute(
            h.idOf(ID.routeAbove),
            h.idOf(ID.brand),
            h.idOf(ID.programAbove),
            'Thailand',
            { priority: 8 },
          ),
          storedRoute(
            h.idOf(ID.routeOtherBrand),
            h.idOf(ID.brandAbove),
            h.idOf(ID.program),
            'Thailand',
            { priority: 9, enabled: false },
          ),
        ],
      });
    };

    describe('isProgramOfBrand', () => {
      const seed = async () => {
        await h.insert({
          offers: [
            storedProgram(h.idOf(ID.programBelow), h.idOf(ID.brand)),
            storedProgram(h.idOf(ID.program), h.idOf(ID.brand)),
            storedProgram(h.idOf(ID.programAbove), h.idOf(ID.brandAbove)),
            storedProgram(h.idOf(ID.programBetween), h.idOf(ID.brandBelow)),
          ],
        });
      };

      it('is true for a program of that brand', async () => {
        await seed();

        await expect(
          h.port().isProgramOfBrand(id('brand'), id('program')),
        ).resolves.toBe(true);
        await expect(
          h.port().isProgramOfBrand(id('brand'), id('programBelow')),
        ).resolves.toBe(true);
      });

      it('is false for a program of another brand', async () => {
        await seed();

        await expect(
          h.port().isProgramOfBrand(id('brand'), id('programAbove')),
        ).resolves.toBe(false);
        await expect(
          h.port().isProgramOfBrand(id('brandAbove'), id('program')),
        ).resolves.toBe(false);
      });

      it('is false for an id no program has, between two stored ones', async () => {
        await h.insert({
          offers: [
            storedProgram(h.idOf(ID.programBelow), h.idOf(ID.brand)),
            storedProgram(h.idOf(ID.programAbove), h.idOf(ID.brand)),
          ],
        });

        await expect(
          h.port().isProgramOfBrand(id('brand'), id('program')),
        ).resolves.toBe(false);
      });
    });

    describe('upsertRoute, outside a run', () => {
      it('stores a new route with the key and the settings, stamped with the write time, and answers it as stored', async () => {
        await seedRouteDecoys();
        const before = await h.stored('routes');

        const answer = await h
          .port()
          .upsertRoute(
            keyOf('Thailand'),
            { priority: 3, enabled: false },
            null,
          );

        expectPlainRow(answer);
        const after = await h.stored('routes');
        expect(after).toHaveLength(4);
        const created = after.find(
          (row) => !before.some((old) => String(old._id) === String(row._id)),
        );
        expect(created).toStrictEqual({
          _id: created?._id,
          brand_id: h.idOf(ID.brand),
          integration_id: h.idOf(ID.program),
          country: 'Thailand',
          priority: 3,
          enabled: false,
          createdAt: WRITTEN_AT,
          updatedAt: WRITTEN_AT,
          __v: 0,
        });
        expect(answer).toStrictEqual(created);
        expect(
          after.filter((row) => String(row._id) !== String(created?._id)),
        ).toStrictEqual(before);
      });

      it('sets the settings on the route with that key only, keeps its other fields, and answers it after the write', async () => {
        await seedRouteDecoys();
        await h.insert({
          routes: [
            storedRoute(
              h.idOf(ID.route),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Thailand',
              { priority: 50, enabled: false },
            ),
          ],
        });
        const before = await h.stored('routes');

        const answer = await h
          .port()
          .upsertRoute(keyOf('Thailand'), { priority: 2, enabled: true }, null);

        const expected = {
          ...before.find((row) => String(row._id) === ID.route),
          priority: 2,
          enabled: true,
          updatedAt: WRITTEN_AT,
        };
        expectPlainRow(answer);
        expect(answer).toStrictEqual(expected);
        expect(await h.stored('routes')).toStrictEqual(
          before.map((row) => (String(row._id) === ID.route ? expected : row)),
        );
      });

      it('matches the country exactly: another country of the same brand and program is a new route', async () => {
        await seedRouteDecoys();

        const answer = await h
          .port()
          .upsertRoute(keyOf('Vietnam'), { priority: 1, enabled: true }, null);

        expect(String(answer?._id)).toBe(ID.routeBelow);
        expect(answer?.priority).toBe(1);
        const created = await h
          .port()
          .upsertRoute(keyOf('Malaysia'), { priority: 4, enabled: true }, null);
        expect(String(created?._id)).not.toBe(ID.routeBelow);
        expect(await h.stored('routes')).toHaveLength(4);
      });

      it('concurrent saves of one new key store one route, and each answers it', async () => {
        const answers = await Promise.all(
          Array.from({ length: 6 }, (_, index) =>
            h
              .port()
              .upsertRoute(
                keyOf('Thailand'),
                { priority: 10 + index, enabled: true },
                null,
              ),
          ),
        );

        const stored = await h.stored('routes');
        expect(stored).toHaveLength(1);
        for (const answer of answers) {
          expect(String(answer?._id)).toBe(String(stored[0]._id));
        }
        expect(answers.map((answer) => answer?.priority)).toContain(
          stored[0].priority,
        );
      });
    });

    describe('upsertRoute, in a run', () => {
      it('is stored when the run commits, and answered as stored', async () => {
        const answer = await h
          .transactions()
          .run((tx) =>
            h
              .port()
              .upsertRoute(
                keyOf('Thailand'),
                { priority: 5, enabled: true },
                tx,
              ),
          );

        expectPlainRow(answer);
        const stored = await h.stored('routes');
        expect(stored).toHaveLength(1);
        expect(answer).toStrictEqual(stored[0]);
        expect(stored[0]).toMatchObject({
          brand_id: h.idOf(ID.brand),
          integration_id: h.idOf(ID.program),
          country: 'Thailand',
          priority: 5,
          enabled: true,
        });
      });

      it('is not seen outside the run before the run commits', async () => {
        await h.insert({
          routes: [
            storedRoute(
              h.idOf(ID.route),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Thailand',
            ),
          ],
        });
        const before = await h.stored('routes');
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .upsertRoute(
              keyOf('Thailand'),
              { priority: 1, enabled: false },
              tx,
            );
          await h
            .port()
            .upsertRoute(keyOf('Vietnam'), { priority: 2, enabled: true }, tx);
          seenOutside = await h.stored('routes');
        });

        expect(seenOutside).toStrictEqual(before);
        const after = await h.stored('routes');
        expect(after).toHaveLength(2);
        expect(after.find((row) => String(row._id) === ID.route)).toMatchObject(
          { priority: 1, enabled: false },
        );
      });

      it('is gone when the run fails after it: no new route, and a stored route keeps its settings', async () => {
        await seedRouteDecoys();
        const before = await h.stored('routes');
        const failure = new Error('the run fails after the route write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .upsertRoute(
                keyOf('Vietnam'),
                { priority: 0, enabled: false },
                tx,
              );
            await h
              .port()
              .upsertRoute(
                keyOf('Thailand'),
                { priority: 1, enabled: true },
                tx,
              );
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('routes')).toStrictEqual(before);
      });
    });

    describe('setRoutePriorityMode', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below'),
            storedBrand(h.idOf(ID.brand), 'wanted', { logo: 'kept' }),
            storedBrand(h.idOf(ID.brandAbove), 'above'),
          ],
        });
      };

      it('puts that brand only in route-priority mode, keeps its other fields, and stamps the write time', async () => {
        await seed();
        const before = await h.stored('brands');

        const answer = await h.port().setRoutePriorityMode(id('brand'), null);

        expect(answer).toBeUndefined();
        expect(await h.stored('brands')).toStrictEqual([
          before[0],
          { ...before[1], route_mode: 'route-priority', updatedAt: WRITTEN_AT },
          before[2],
        ]);
      });

      it('writes nothing, and stores no brand, for an id no brand has', async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below'),
            storedBrand(h.idOf(ID.brandAbove), 'above'),
          ],
        });
        const before = await h.stored('brands');

        await h.port().setRoutePriorityMode(id('brand'), null);

        expect(await h.stored('brands')).toStrictEqual(before);
      });

      it('in a run, is not seen outside before the run commits, and is stored when it commits', async () => {
        await seed();
        const before = await h.stored('brands');
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h.port().setRoutePriorityMode(id('brand'), tx);
          seenOutside = await h.stored('brands');
        });

        expect(seenOutside).toStrictEqual(before);
        expect((await h.stored('brands'))[1]).toMatchObject({
          route_mode: 'route-priority',
          updatedAt: WRITTEN_AT,
        });
      });

      it('in a run, is gone when the run fails after it', async () => {
        await seed();
        const before = await h.stored('brands');
        const failure = new Error('the run fails after the mode write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h.port().setRoutePriorityMode(id('brand'), tx);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('brands')).toStrictEqual(before);
      });
    });

    describe('findRouteModeOfBrand', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below', {
              route_mode: 'route-priority',
            }),
            storedBrand(h.idOf(ID.brand), 'wanted', { logo: 'kept' }),
            storedBrand(h.idOf(ID.brandAbove), 'above', {
              route_mode: 'route-priority',
            }),
          ],
        });
      };

      it('answers that brand only, with its id and route mode and no other field', async () => {
        await seed();

        const answer = await h.port().findRouteModeOfBrand(id('brand'), null);

        expectPlainRow(answer);
        expect(answer).toStrictEqual({
          _id: h.idOf(ID.brand),
          route_mode: 'legacy',
        });
        await expect(
          h.port().findRouteModeOfBrand(id('brandAbove'), null),
        ).resolves.toStrictEqual({
          _id: h.idOf(ID.brandAbove),
          route_mode: 'route-priority',
        });
      });

      it('answers a brand with no stored route mode with its id only', async () => {
        const bare = storedBrand(h.idOf(ID.brand), 'bare');
        delete bare.route_mode;
        await h.insert({ brands: [bare] });

        await expect(
          h.port().findRouteModeOfBrand(id('brand'), null),
        ).resolves.toStrictEqual({ _id: h.idOf(ID.brand) });
      });

      it('answers null for an id no brand has, between two stored ones', async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below'),
            storedBrand(h.idOf(ID.brandAbove), 'above'),
          ],
        });

        await expect(
          h.port().findRouteModeOfBrand(id('brand'), null),
        ).resolves.toBeNull();
      });

      it('in a run, sees the route mode the run wrote; outside the run, the stored one', async () => {
        await seed();
        let inside: unknown;
        let outside: unknown;

        await h.transactions().run(async (tx) => {
          await h.port().setRoutePriorityMode(id('brand'), tx);
          inside = await h.port().findRouteModeOfBrand(id('brand'), tx);
          outside = await h.port().findRouteModeOfBrand(id('brand'), null);
        });

        expect(inside).toStrictEqual({
          _id: h.idOf(ID.brand),
          route_mode: 'route-priority',
        });
        expect(outside).toStrictEqual({
          _id: h.idOf(ID.brand),
          route_mode: 'legacy',
        });
      });
    });

    describe('listLiveProgramCountries', () => {
      const program = (
        key: keyof typeof ID,
        extra: Row = {},
        brand = ID.brand,
      ) => ({
        ...storedProgram(h.idOf(ID[key]), h.idOf(brand)),
        ...extra,
      });
      const seed = async () => {
        const noDisabled = program('programNoDisabled', { status: 'live' });
        delete noDisabled.disabled;
        const noCountries = program('programNoCountries', { status: 'live' });
        delete noCountries.countries;
        await h.insert({
          offers: [
            program('program', {
              countries: 'Thailand, Vietnam',
              status: 'live',
              partner_availability: 'available',
            }),
            program('programNoStatus', { countries: 'Malaysia' }),
            noCountries,
            program('programDisabled', { disabled: true, status: 'live' }),
            noDisabled,
            program('programPending', { status: 'pending_review' }),
            program('programRejected', { status: 'rejected' }),
            program('programUnavailable', {
              status: 'live',
              partner_availability: 'unavailable',
            }),
            program('programAbove', { status: 'live' }, ID.brandAbove),
          ],
        });
      };
      const byId = (rows: Row[]) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it("lists the brand's live programs only, each with its id and countries and no other field", async () => {
        await seed();

        const answer = await h
          .port()
          .listLiveProgramCountries(id('brand'), null);

        expectPlainRow(answer);
        expect(byId(answer as Row[])).toStrictEqual([
          { _id: h.idOf(ID.program), countries: 'Thailand, Vietnam' },
          { _id: h.idOf(ID.programNoStatus), countries: 'Malaysia' },
          { _id: h.idOf(ID.programNoCountries) },
        ]);
      });

      it('lists nothing for a brand with no live program', async () => {
        await seed();

        await expect(
          h.port().listLiveProgramCountries(id('brandBetween'), null),
        ).resolves.toEqual([]);
      });

      it('in a run, sees countries the run wrote; outside the run, the stored ones', async () => {
        await seed();
        let inside: Row[] = [];
        let outside: Row[] = [];

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .mirrorProgramCountries(
              id('brand'),
              id('program'),
              { countries: 'Laos', countries_iso: ['LA'] },
              tx,
            );
          inside = await h.port().listLiveProgramCountries(id('brand'), tx);
          outside = await h.port().listLiveProgramCountries(id('brand'), null);
        });

        expect(
          inside.find((row) => String(row._id) === ID.program)?.countries,
        ).toBe('Laos');
        expect(
          outside.find((row) => String(row._id) === ID.program)?.countries,
        ).toBe('Thailand, Vietnam');
      });
    });

    describe('addRouteIfMissing, outside a run', () => {
      it('stores a new route with the key and the settings, stamped with the write time, and answers nothing', async () => {
        await seedRouteDecoys();
        const before = await h.stored('routes');

        const answer = await h
          .port()
          .addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, null);

        expect(answer).toBeUndefined();
        const after = await h.stored('routes');
        expect(after).toHaveLength(4);
        const created = after.find(
          (row) => !before.some((old) => String(old._id) === String(row._id)),
        );
        expect(created).toStrictEqual({
          _id: created?._id,
          brand_id: h.idOf(ID.brand),
          integration_id: h.idOf(ID.program),
          country: 'Thailand',
          priority: 1000,
          enabled: true,
          createdAt: WRITTEN_AT,
          updatedAt: WRITTEN_AT,
          __v: 0,
        });
        expect(
          after.filter((row) => String(row._id) !== String(created?._id)),
        ).toStrictEqual(before);
      });

      it('keeps the route that has the key: its settings and other fields stay, and only its updatedAt becomes the write time', async () => {
        await seedRouteDecoys();
        await h.insert({
          routes: [
            storedRoute(
              h.idOf(ID.route),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Thailand',
              { priority: 50, enabled: false },
            ),
          ],
        });
        const before = await h.stored('routes');

        await h
          .port()
          .addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, null);

        expect(await h.stored('routes')).toStrictEqual(
          before.map((row) =>
            String(row._id) === ID.route
              ? { ...row, updatedAt: WRITTEN_AT }
              : row,
          ),
        );
      });

      it('concurrent calls for one new key store one route', async () => {
        await Promise.all(
          Array.from({ length: 6 }, () =>
            h
              .port()
              .addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, null),
          ),
        );

        const stored = await h.stored('routes');
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({
          brand_id: h.idOf(ID.brand),
          integration_id: h.idOf(ID.program),
          country: 'Thailand',
          priority: 1000,
          enabled: true,
        });
      });
    });

    describe('addRouteIfMissing, in a run', () => {
      it('is not seen outside the run before the run commits, and is stored when it commits', async () => {
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, tx);
          seenOutside = await h.stored('routes');
        });

        expect(seenOutside).toEqual([]);
        const stored = await h.stored('routes');
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({
          brand_id: h.idOf(ID.brand),
          integration_id: h.idOf(ID.program),
          country: 'Thailand',
          ...LEGACY_SETTINGS,
        });
      });

      it('is gone when the run fails after it', async () => {
        await seedRouteDecoys();
        const before = await h.stored('routes');
        const failure = new Error('the run fails after the coverage write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, tx);
            await h
              .port()
              .addRouteIfMissing(keyOf('Vietnam'), LEGACY_SETTINGS, tx);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('routes')).toStrictEqual(before);
      });
    });

    describe('listEnabledRouteCountries', () => {
      const seed = async () => {
        await seedRouteDecoys();
        await h.insert({
          routes: [
            storedRoute(
              h.idOf(ID.route),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Thailand',
            ),
            storedRoute(
              h.idOf(ID.routeSpaced),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              ' Laos ',
            ),
          ],
        });
      };
      const byId = (rows: Row[]) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it('lists the enabled routes of that brand and program only, each with its id and country as stored and no other field', async () => {
        // routeBelow (that brand and program, Vietnam) is enabled too.
        await seed();

        const answer = await h
          .port()
          .listEnabledRouteCountries(id('brand'), id('program'), null);

        expectPlainRow(answer);
        expect(byId(answer as Row[])).toStrictEqual([
          { _id: h.idOf(ID.routeBelow), country: 'Vietnam' },
          { _id: h.idOf(ID.route), country: 'Thailand' },
          { _id: h.idOf(ID.routeSpaced), country: ' Laos ' },
        ]);
      });

      it('does not list a disabled route', async () => {
        await h.insert({
          routes: [
            storedRoute(
              h.idOf(ID.route),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Thailand',
              { enabled: false },
            ),
            storedRoute(
              h.idOf(ID.routeAbove),
              h.idOf(ID.brand),
              h.idOf(ID.program),
              'Vietnam',
            ),
          ],
        });

        await expect(
          h.port().listEnabledRouteCountries(id('brand'), id('program'), null),
        ).resolves.toStrictEqual([
          { _id: h.idOf(ID.routeAbove), country: 'Vietnam' },
        ]);
      });

      it('in a run, sees routes the run wrote; outside the run, the stored ones', async () => {
        await seed();
        let inside: Row[] = [];
        let outside: Row[] = [];

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .upsertRoute(keyOf('Malaysia'), { priority: 1, enabled: true }, tx);
          inside = await h
            .port()
            .listEnabledRouteCountries(id('brand'), id('program'), tx);
          outside = await h
            .port()
            .listEnabledRouteCountries(id('brand'), id('program'), null);
        });

        expect(inside.map((row) => row.country)).toContain('Malaysia');
        expect(inside).toHaveLength(4);
        expect(outside.map((row) => row.country)).not.toContain('Malaysia');
        expect(outside).toHaveLength(3);
      });
    });

    describe('mirrorProgramCountries', () => {
      const MIRROR = {
        countries: 'Thailand, Malaysia',
        countries_iso: ['TH', 'MY'],
      };
      const seed = async () => {
        await h.insert({
          offers: [
            storedProgram(h.idOf(ID.programBelow), h.idOf(ID.brand)),
            {
              ...storedProgram(h.idOf(ID.program), h.idOf(ID.brand)),
              countries_iso: ['TH'],
              status: 'live',
            },
            storedProgram(h.idOf(ID.programAbove), h.idOf(ID.brand)),
          ],
        });
      };

      it('sets the countries and their tokens on that program only, keeps its other fields, stamps the write time, and answers nothing', async () => {
        await seed();
        const before = await h.stored('offers');

        const answer = await h
          .port()
          .mirrorProgramCountries(id('brand'), id('program'), MIRROR, null);

        expect(answer).toBeUndefined();
        expect(await h.stored('offers')).toStrictEqual([
          before[0],
          { ...before[1], ...MIRROR, updatedAt: WRITTEN_AT },
          before[2],
        ]);
      });

      it('stores an empty mirror as an empty string and an empty list', async () => {
        await seed();

        await h
          .port()
          .mirrorProgramCountries(
            id('brand'),
            id('program'),
            { countries: '', countries_iso: [] },
            null,
          );

        expect((await h.stored('offers'))[1]).toMatchObject({
          countries: '',
          countries_iso: [],
        });
      });

      it('writes nothing for a program of another brand, nor for an id no program has', async () => {
        await seed();
        const before = await h.stored('offers');

        await h
          .port()
          .mirrorProgramCountries(
            id('brandAbove'),
            id('program'),
            MIRROR,
            null,
          );
        await h
          .port()
          .mirrorProgramCountries(
            id('brand'),
            id('programBetween'),
            MIRROR,
            null,
          );

        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('in a run, is not seen outside before the run commits, and is stored when it commits', async () => {
        await seed();
        const before = await h.stored('offers');
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .mirrorProgramCountries(id('brand'), id('program'), MIRROR, tx);
          seenOutside = await h.stored('offers');
        });

        expect(seenOutside).toStrictEqual(before);
        expect((await h.stored('offers'))[1]).toMatchObject({
          ...MIRROR,
          updatedAt: WRITTEN_AT,
        });
      });

      it('in a run, is gone when the run fails after it', async () => {
        await seed();
        const before = await h.stored('offers');
        const failure = new Error('the run fails after the mirror write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .mirrorProgramCountries(id('brand'), id('program'), MIRROR, tx);
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('offers')).toStrictEqual(before);
      });
    });

    describe('a store failure throws', () => {
      it("isProgramOfBrand rejects with the store's error, never false", async () => {
        const error = await rejectionOf(
          h.brokenPort().isProgramOfBrand(id('brand'), id('program')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("upsertRoute rejects with the store's error, never null, outside a run and in one", async () => {
        const outside = await rejectionOf(
          h
            .brokenPort()
            .upsertRoute(
              keyOf('Thailand'),
              { priority: 1, enabled: true },
              null,
            ),
        );
        expect(h.isStoreDownError(outside)).toBe(true);

        let inRun: unknown;
        await rejectionOf(
          h.transactions().run(async (tx) => {
            try {
              await h
                .brokenPort()
                .upsertRoute(
                  keyOf('Thailand'),
                  { priority: 1, enabled: true },
                  tx,
                );
            } catch (thrown) {
              inRun = thrown;
              throw thrown;
            }
          }),
        );
        expect(h.isStoreDownError(inRun)).toBe(true);
      });

      it("setRoutePriorityMode rejects with the store's error, outside a run and in one", async () => {
        const outside = await rejectionOf(
          h.brokenPort().setRoutePriorityMode(id('brand'), null),
        );
        expect(h.isStoreDownError(outside)).toBe(true);

        let inRun: unknown;
        await rejectionOf(
          h.transactions().run(async (tx) => {
            try {
              await h.brokenPort().setRoutePriorityMode(id('brand'), tx);
            } catch (thrown) {
              inRun = thrown;
              throw thrown;
            }
          }),
        );
        expect(h.isStoreDownError(inRun)).toBe(true);
      });

      /** `call` rejects with the store's error outside a run and in one. */
      const rejectsBothWays = async (
        call: (port: BrandRoutesPort, tx: never) => Promise<unknown>,
      ) => {
        const outside = await rejectionOf(call(h.brokenPort(), null as never));
        expect(h.isStoreDownError(outside)).toBe(true);

        let inRun: unknown;
        await rejectionOf(
          h.transactions().run(async (tx) => {
            try {
              await call(h.brokenPort(), tx as never);
            } catch (thrown) {
              inRun = thrown;
              throw thrown;
            }
          }),
        );
        expect(h.isStoreDownError(inRun)).toBe(true);
      };

      it("findRouteModeOfBrand rejects with the store's error, never null, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.findRouteModeOfBrand(id('brand'), tx),
        );
      });

      it("listLiveProgramCountries rejects with the store's error, never an empty list, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.listLiveProgramCountries(id('brand'), tx),
        );
      });

      it("addRouteIfMissing rejects with the store's error, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.addRouteIfMissing(keyOf('Thailand'), LEGACY_SETTINGS, tx),
        );
      });

      it("listEnabledRouteCountries rejects with the store's error, never an empty list, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.listEnabledRouteCountries(id('brand'), id('program'), tx),
        );
      });

      it("mirrorProgramCountries rejects with the store's error, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.mirrorProgramCountries(
            id('brand'),
            id('program'),
            { countries: 'Thailand', countries_iso: ['TH'] },
            tx,
          ),
        );
      });
    });
  });
}
