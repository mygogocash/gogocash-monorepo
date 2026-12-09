import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { BrandRoutesPort } from './brand-routes.port';

/**
 * The brand routes port's contract (#6464 Parts 8 to 13): what every adapter of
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
 * - **`findLiveBrand` (Part 10):** that brand, every stored field, while
 *   `disabled` is stored as false; null for a disabled brand, one with no
 *   stored `disabled` and an id between two stored ones; in a run it sees
 *   what the run wrote.
 * - **`createProgram` (Part 10):** stores the program with its id, cast by
 *   the offer schema, stamped with the write time and `__v` 0, answered as
 *   stored; a program missing a required field rejects and stores nothing;
 *   in a run it is unseen before the commit and gone when the run fails.
 * - **`findProgramOfSource` (Part 10):** that program of that source, every
 *   stored field; null for another source and an id between two stored
 *   ones; in a run it sees a program the run created.
 * - **`claimProgram` (Part 10):** sets the fields on a claimable candidate
 *   (in no brand, null or none, or in the claim's brand) and answers it after
 *   the write; claims nothing, writing nothing, for a candidate in another
 *   brand, a manual one, an unavailable one, another source or an unknown
 *   id; with `onlyWithoutCashbackAnswer` it claims only a candidate with no
 *   stored answer; a refused value rejects and writes nothing; two
 *   concurrent claims for two brands: one wins; in a run, unseen before the
 *   commit and gone when the run fails.
 * - **`restoreClaimedProgram` (Part 10):** sets and removes the fields on
 *   the program exactly as the claim left it and answers true; false,
 *   writing nothing, for another `updatedAt`, another brand, a status other
 *   than approved, or a disabled program.
 * - **`programsSplitFromInvolveDuplicate` (Part 10):** the rows whose
 *   Involve duplicate is in another brand; empty for a duplicate in no brand
 *   or in this one, for a row that is not an Involve row, and for a row with
 *   no duplicate.
 * - **`holdInvolveDuplicates` (Part 10):** a duplicate in no brand or in
 *   this one gets only a new `updatedAt`, and the answer is true; a
 *   duplicate in another brand is not written and the answer is false; no
 *   Involve row writes nothing and answers true; in a run the hold is unseen
 *   before the commit and gone when the run fails, and a duplicate the run
 *   created in another brand is seen.
 * - **`findProgramGoLiveState` (Part 11):** that program of that brand,
 *   with its id and go-live fields only, each as stored, and only those it
 *   has; null for a program of another brand and an id between two stored
 *   ones; read outside any run, so a program a run has not committed is
 *   not seen.
 * - **`findProgramMemberRates` (Part 11):** that program of that brand,
 *   with its id and member-rate fields only, each as stored; with a source,
 *   only when the program has it; null for another brand, another source
 *   and an id between two stored ones; read outside any run.
 * - **`findImpactProgramForLink` (Part 11):** the brand's Impact program
 *   with the same tracking link, or the campaign as its provider id (a
 *   string) or its offer id (a number), as the offer schema reads it (its
 *   defaults for fields the row lacks); null for another brand, another
 *   source, an id stored as the other type and a program that shares none
 *   of the three; in a run it sees an Impact program the run created.
 * - **`listLiveBrandsNamed` (Part 12):** the brands stored with `disabled`
 *   false whose name is exactly one asked for, each with its id and the
 *   match fields only, each as stored; a disabled brand, one with no stored
 *   `disabled`, a name not asked for, and a name with spaces around it or in
 *   another case are not listed; two live brands with one name are both
 *   listed; no names list none.
 * - **`listImpactProgramsOfBrands` (Part 12):** the Impact programs of the
 *   brands asked for, disabled or not, each with its id and the bulk fields
 *   only, each as stored; another source and another brand are not listed;
 *   no brands list none; read outside any run.
 * - **`findBrandDefaultCountry` (Part 12):** that brand, disabled or not,
 *   with its id and default country only (its id only when it has none);
 *   null for an id between two stored ones.
 * - **`isShopSlugHeldByAnother` (Part 12):** true for a slug another brand
 *   holds, disabled or not; false for one only that brand holds, or none.
 * - **`setImpactProgramRates` (Part 12):** sets the fields on that Impact
 *   program of that brand, stamps the write time, keeps its other fields,
 *   and answers it as stored before the write; another brand, another
 *   source, the other fee mode and an unknown id answer null and write
 *   nothing; a refused value rejects and writes nothing; written outside
 *   any run.
 * - **`findWholeBrand` (Part 13):** that brand, disabled or not, every
 *   stored field as stored; null for an id between two stored ones.
 * - **`findProgramSource` (Part 13):** that program of that brand, with its
 *   id and source only (its id only when it has none); null for a program
 *   of another brand and an id between two stored ones.
 * - **`findProgramTerms` (Part 13):** that program of that brand, with its
 *   id and the terms fields only, each exactly as stored (a cap or rate
 *   stored as text stays text, a null stays null, a missing field stays
 *   absent); null for a program of another brand and an unknown id.
 * - **`setProgramOfBrand` (Part 13):** sets the fields on that program of
 *   that brand, a zero and a false included, stamps the write time, keeps
 *   its other fields, and answers it after the write as the offer schema
 *   reads it (its defaults for fields the row lacks); another brand and an
 *   unknown id answer null and write nothing; a refused value rejects and
 *   writes nothing; two saves of different fields started together both
 *   land; the same save sent twice leaves the program as the first left
 *   it; written outside any run.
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
  // Part 10: the attach's candidate, its Involve duplicate and decoys.
  candidate: '646408c0ffee0000000000e2',
  candidateBelow: '646408c0ffee0000000000e1',
  candidateAbove: '646408c0ffee0000000000e3',
  duplicate: '646408c0ffee0000000000e5',
  created: '646408c0ffee0000000000e7',
  // Part 11: the Attach helpers' programs and decoys.
  helper: '646408c0ffee0000000000f2',
  helperBelow: '646408c0ffee0000000000f1',
  helperAbove: '646408c0ffee0000000000f3',
  helperBetween: '646408c0ffee0000000000f4',
  impactByProvider: '646408c0ffee0000000000f5',
  impactByOffer: '646408c0ffee0000000000f6',
  impactOtherBrand: '646408c0ffee0000000000f7',
  impactManual: '646408c0ffee0000000000f8',
  impactNumberProvider: '646408c0ffee0000000000f9',
  impactStringOffer: '646408c0ffee0000000000fa',
  // Part 12: the bulk import's brands, programs and decoys.
  bulkBrandBelow: '646408c0ffee0000000000d1',
  bulkBrand: '646408c0ffee0000000000d2',
  bulkBrandAbove: '646408c0ffee0000000000d3',
  bulkDisabled: '646408c0ffee0000000000d5',
  bulkNoDisabled: '646408c0ffee0000000000d6',
  bulkSpaced: '646408c0ffee0000000000d7',
  bulkLower: '646408c0ffee0000000000d8',
  bulkProgramBelow: '646408c0ffee0000000000d9',
  bulkProgram: '646408c0ffee0000000000da',
  bulkProgramAbove: '646408c0ffee0000000000db',
  bulkProgramBetween: '646408c0ffee0000000000dc',
  // Part 13: the integration save's brands, programs and decoys.
  saveBrandBelow: '646408c0ffee0000000000a1',
  saveBrand: '646408c0ffee0000000000a2',
  saveBrandAbove: '646408c0ffee0000000000a3',
  saveBrandBetween: '646408c0ffee0000000000a4',
  saveProgramBelow: '646408c0ffee0000000000a5',
  saveProgram: '646408c0ffee0000000000a6',
  saveProgramAbove: '646408c0ffee0000000000a7',
  saveProgramBetween: '646408c0ffee0000000000a8',
  saveProgramOther: '646408c0ffee0000000000a9',
};

/** Part 11: the Impact click URL and its campaign. */
const IMPACT_LINK = 'https://example.sjv.io/c/111/222/640911';
const IMPACT_CAMPAIGN = 640911;

/** An Involve campaign id the Part 10 candidate and its duplicate share. */
const CAMPAIGN = 640810;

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

/** A stored program a Part 10 attach can claim: pending, off, in no brand. */
function storedCandidate(id: unknown, offerId: number, extra: Row = {}): Row {
  return {
    _id: id,
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Candidate ${offerId}`,
    source: 'involve',
    sync_mode: 'managed',
    status: 'pending_review',
    disabled: true,
    partner_availability: 'available',
    tracking_link: 'https://track.example/candidate',
    countries: 'Thailand',
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
  };
}

/** A manual program as the Part 10 attach builds it (the fields it always sets). */
function newManualProgram(id: unknown, brandId: unknown, offerId: number): Row {
  return {
    _id: id,
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: 'Stored brand - manual',
    offer_name_display: 'Stored brand',
    description: '',
    preview_url: 'https://track.example/manual',
    currency: 'THB',
    lookup_value: `stored_brand_manual_${offerId}`,
    validation_terms: 0,
    payment_terms: 0,
    marketplace_store_offer: false,
    categories: '',
    countries: 'Thailand, Vietnam',
    countries_iso: ['TH', 'VN'],
    commissions: [],
    special_commissions: [],
    tracking_link: 'https://track.example/manual',
    commission_tracking: 'manual',
    tracking_type: 'link',
    directory_page: 'https://track.example/manual',
    disabled: true,
    commission_store: 0,
    max_cap: 0,
    product_type: [],
    source: 'manual',
    sync_mode: 'manual',
    affiliate_network_id: null,
    status: 'pending_review',
    partner_availability: 'available',
    partner_last_sync_state: 'never',
    brand_id: brandId,
    is_global: false,
    default_country: 'TH',
  };
}

/** What an attach sets when it claims a candidate (a part of it). */
function attachSetFor(brandId: unknown): Row {
  return {
    brand_id: brandId,
    sync_mode: 'managed',
    offer_name: 'Stored brand',
    status: 'approved',
    disabled: false,
    countries: 'Thailand, Vietnam',
    countries_iso: ['TH', 'VN'],
  };
}

/** Part 11: a stored program with every go-live and member-rate field, and more. */
function storedHelperProgram(
  id: unknown,
  brandId: unknown,
  extra: Row = {},
): Row {
  return {
    _id: id,
    brand_id: brandId,
    offer_id: 640900,
    merchant_id: 640900,
    offer_name: 'Helper program',
    source: 'impact',
    sync_mode: 'managed',
    status: 'pending_review',
    disabled: true,
    cashback_allowed: true,
    commission_store: 4.5,
    commissions: [{ Commission: '7%', type: 'percent' }],
    product_type: [{ name: 'Shoes', commission_store: '3' }],
    upsize_special_commission: 6,
    upsize_product_types: [{ name: 'Bags', commission: '5' }],
    partner_availability: 'available',
    tracking_link: 'https://track.example/helper',
    countries: 'Thailand',
    max_cap: 100,
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
  };
}

/** Part 11: a stored Impact program of `brandId`, every field the schema defaults stored. */
function storedImpactProgram(
  id: unknown,
  brandId: unknown,
  extra: Row = {},
): Row {
  return {
    _id: id,
    brand_id: brandId,
    offer_id: 640990,
    merchant_id: 640990,
    offer_name: 'Impact program',
    source: 'impact',
    sync_mode: 'manual',
    status: 'pending_review',
    disabled: true,
    tracking_link: 'https://example.sjv.io/c/111/222/640990',
    provider_external_id: '640990',
    countries: 'Thailand',
    createdAt: STAMPED_AT,
    updatedAt: STAMPED_AT,
    __v: 0,
    ...extra,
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

    describe('findLiveBrand', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below'),
            storedBrand(h.idOf(ID.brand), 'live', {
              description: 'A stored brand',
              categories: ['Fashion'],
            }),
            storedBrand(h.idOf(ID.brandAbove), 'above', { disabled: true }),
          ],
        });
      };

      it('answers that brand while it is not disabled, every stored field', async () => {
        await seed();

        const answer = await h.port().findLiveBrand(id('brand'), null);

        expectPlainRow(answer);
        const stored = await h.stored('brands');
        expect(answer).toStrictEqual(
          stored.find((row) => String(row._id) === ID.brand),
        );
      });

      it('answers null for a disabled brand, a brand with no stored disabled, and an id no brand has', async () => {
        await seed();
        const noDisabled = storedBrand(h.idOf(ID.brandBetween), 'no-flag');
        delete noDisabled.disabled;
        await h.insert({ brands: [noDisabled] });

        await expect(
          h.port().findLiveBrand(id('brandAbove'), null),
        ).resolves.toBeNull();
        await expect(
          h.port().findLiveBrand(id('brandBetween'), null),
        ).resolves.toBeNull();
        await h.reset();
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'below'),
            storedBrand(h.idOf(ID.brandAbove), 'above'),
          ],
        });
        await expect(
          h.port().findLiveBrand(id('brand'), null),
        ).resolves.toBeNull();
      });

      it('in a run, sees what the run wrote; outside the run, the stored brand', async () => {
        await seed();
        let inRun: Row | null = null;
        let outside: Row | null = null;

        await h.transactions().run(async (tx) => {
          await h.port().setRoutePriorityMode(id('brand'), tx);
          inRun = (await h
            .port()
            .findLiveBrand(id('brand'), tx)) as unknown as Row | null;
          outside = (await h
            .port()
            .findLiveBrand(id('brand'), null)) as unknown as Row | null;
        });

        expect(inRun).toMatchObject({ route_mode: 'route-priority' });
        expect(outside).toMatchObject({ route_mode: 'legacy' });
      });
    });

    describe('createProgram', () => {
      it('stores the program with its id, cast by the offer schema, stamped with the write time and __v 0, and answers it as stored', async () => {
        await h.insert({
          offers: [storedProgram(h.idOf(ID.programBelow), h.idOf(ID.brand))],
        });

        const answer = await h
          .port()
          .createProgram(
            newManualProgram(
              h.idOf(ID.created),
              h.idOf(ID.brand),
              64081,
            ) as never,
            null,
          );

        expectPlainRow(answer);
        const stored = await h.stored('offers');
        expect(stored).toHaveLength(2);
        const created = stored.find((row) => String(row._id) === ID.created);
        expect(answer).toStrictEqual(created);
        expect(created).toMatchObject({
          _id: h.idOf(ID.created),
          offer_id: 64081,
          merchant_id: 64081,
          source: 'manual',
          sync_mode: 'manual',
          status: 'pending_review',
          disabled: true,
          brand_id: h.idOf(ID.brand),
          countries: 'Thailand, Vietnam',
          countries_iso: ['TH', 'VN'],
          affiliate_network_id: null,
          createdAt: WRITTEN_AT,
          updatedAt: WRITTEN_AT,
          __v: 0,
        });
      });

      it('rejects a program the offer schema refuses (no offer name), and stores nothing', async () => {
        const program = newManualProgram(
          h.idOf(ID.created),
          h.idOf(ID.brand),
          64082,
        );
        delete program.offer_name;

        const error = await rejectionOf(
          h.port().createProgram(program as never, null),
        );

        expect(error).toBeInstanceOf(Error);
        expect(await h.stored('offers')).toEqual([]);
      });

      it('in a run, is not seen outside before the run commits, and is stored when it commits', async () => {
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .createProgram(
              newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.brand),
                64083,
              ) as never,
              tx,
            );
          seenOutside = await h.stored('offers');
        });

        expect(seenOutside).toEqual([]);
        expect(await h.stored('offers')).toEqual([
          expect.objectContaining({ _id: h.idOf(ID.created), offer_id: 64083 }),
        ]);
      });

      it('in a run, is gone when the run fails after it', async () => {
        const failure = new Error('the run fails after the program write');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .createProgram(
                newManualProgram(
                  h.idOf(ID.created),
                  h.idOf(ID.brand),
                  64084,
                ) as never,
                tx,
              );
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('offers')).toEqual([]);
      });
    });

    describe('findProgramOfSource', () => {
      const seed = async () => {
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidateBelow), 64101),
            storedCandidate(h.idOf(ID.candidate), 64102),
            storedCandidate(h.idOf(ID.candidateAbove), 64103, {
              source: 'optimise',
            }),
          ],
        });
      };

      it('answers the program with that id and source, every stored field', async () => {
        await seed();

        const answer = await h
          .port()
          .findProgramOfSource(id('candidate'), 'involve', null);

        expectPlainRow(answer);
        const stored = await h.stored('offers');
        expect(answer).toStrictEqual(
          stored.find((row) => String(row._id) === ID.candidate),
        );
      });

      it('answers null for a program of another source, and for an id no program has, between two stored ones', async () => {
        await seed();

        await expect(
          h.port().findProgramOfSource(id('candidateAbove'), 'involve', null),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramOfSource(id('candidate'), 'optimise', null),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramOfSource(id('duplicate'), 'involve', null),
        ).resolves.toBeNull();
      });

      it('in a run, sees a program the run created; outside the run, nothing', async () => {
        let inRun: unknown;
        let outside: unknown;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .createProgram(
              newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.brand),
                64104,
              ) as never,
              tx,
            );
          inRun = await h
            .port()
            .findProgramOfSource(id('created'), 'manual', tx);
          outside = await h
            .port()
            .findProgramOfSource(id('created'), 'manual', null);
        });

        expect(inRun).toMatchObject({
          _id: h.idOf(ID.created),
          offer_id: 64104,
        });
        expect(outside).toBeNull();
      });
    });

    describe('claimProgram', () => {
      const claimFor = (
        brand: 'brand' | 'brandAbove',
        onlyWithoutCashbackAnswer = false,
      ) => ({
        programId: id('candidate'),
        source: 'involve' as const,
        brandId: id(brand),
        onlyWithoutCashbackAnswer,
      });
      const storedCandidateRow = async () =>
        (await h.stored('offers')).find(
          (row) => String(row._id) === ID.candidate,
        );

      it('claims a candidate in no brand: sets the fields, stamps the write time, keeps its other fields, and answers it after the write', async () => {
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidateBelow), 64201),
            storedCandidate(h.idOf(ID.candidate), 64202),
          ],
        });
        const before = await h.stored('offers');

        const answer = await h
          .port()
          .claimProgram(
            claimFor('brand'),
            attachSetFor(h.idOf(ID.brand)),
            null,
          );

        expectPlainRow(answer);
        const after = await h.stored('offers');
        const claimed = after.find((row) => String(row._id) === ID.candidate);
        // The answer is the written document as Mongoose builds it: every
        // stored field, and the schema's defaults for fields not stored, as
        // the service's answer projected it before the move.
        expect(answer).toMatchObject(claimed!);
        expect(claimed).toStrictEqual({
          ...before.find((row) => String(row._id) === ID.candidate),
          ...attachSetFor(h.idOf(ID.brand)),
          updatedAt: WRITTEN_AT,
        });
        expect(
          after.find((row) => String(row._id) === ID.candidateBelow),
        ).toStrictEqual(
          before.find((row) => String(row._id) === ID.candidateBelow),
        );
      });

      it("claims a candidate with a null brand, and one already in the claim's brand", async () => {
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidate), 64203, { brand_id: null }),
          ],
        });
        await expect(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              null,
            ),
        ).resolves.toMatchObject({ brand_id: h.idOf(ID.brand) });

        await expect(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              { ...attachSetFor(h.idOf(ID.brand)), offer_name: 'Again' },
              null,
            ),
        ).resolves.toMatchObject({
          brand_id: h.idOf(ID.brand),
          offer_name: 'Again',
        });
      });

      it('claims nothing, and writes nothing, for a candidate in another brand', async () => {
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidate), 64204, {
              brand_id: h.idOf(ID.brandAbove),
            }),
          ],
        });
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              null,
            ),
        ).resolves.toBeNull();
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('claims nothing, and writes nothing, for a manual program, an unavailable one, another source, or an id no program has', async () => {
        const set = attachSetFor(h.idOf(ID.brand));
        for (const extra of [
          { sync_mode: 'manual' },
          { partner_availability: 'unavailable' },
          { source: 'optimise' },
        ]) {
          await h.reset();
          await h.insert({
            offers: [storedCandidate(h.idOf(ID.candidate), 64205, extra)],
          });
          const before = await h.stored('offers');

          await expect(
            h.port().claimProgram(claimFor('brand'), set, null),
          ).resolves.toBeNull();
          expect(await h.stored('offers')).toStrictEqual(before);
        }

        await h.reset();
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidateBelow), 64206),
            storedCandidate(h.idOf(ID.candidateAbove), 64207),
          ],
        });
        const before = await h.stored('offers');
        await expect(
          h.port().claimProgram(claimFor('brand'), set, null),
        ).resolves.toBeNull();
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('claims a candidate with no sync mode and no availability stored', async () => {
        const candidate = storedCandidate(h.idOf(ID.candidate), 64208);
        delete candidate.sync_mode;
        delete candidate.partner_availability;
        await h.insert({ offers: [candidate] });

        await expect(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              null,
            ),
        ).resolves.toMatchObject({ brand_id: h.idOf(ID.brand) });
      });

      it('saving a cashback answer claims only a candidate with no stored answer', async () => {
        const set = {
          ...attachSetFor(h.idOf(ID.brand)),
          cashback_allowed: true,
        };
        await h.insert({
          offers: [
            storedCandidate(h.idOf(ID.candidate), 64209, {
              cashback_allowed: false,
            }),
          ],
        });
        const before = await h.stored('offers');

        await expect(
          h.port().claimProgram(claimFor('brand', true), set, null),
        ).resolves.toBeNull();
        expect(await h.stored('offers')).toStrictEqual(before);
        // Without an answer to save, the stored answer does not matter.
        await expect(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              null,
            ),
        ).resolves.toMatchObject({ cashback_allowed: false });

        for (const stored of [null, undefined]) {
          await h.reset();
          const candidate = storedCandidate(h.idOf(ID.candidate), 64210, {
            cashback_allowed: stored,
          });
          if (stored === undefined) delete candidate.cashback_allowed;
          await h.insert({ offers: [candidate] });

          await expect(
            h.port().claimProgram(claimFor('brand', true), set, null),
          ).resolves.toMatchObject({ cashback_allowed: true });
        }
      });

      it('rejects a value the offer schema refuses, and writes nothing', async () => {
        await h.insert({
          offers: [storedCandidate(h.idOf(ID.candidate), 64211)],
        });
        const before = await h.stored('offers');

        const error = await rejectionOf(
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              { ...attachSetFor(h.idOf(ID.brand)), status: 'not-a-status' },
              null,
            ),
        );

        expect(error).toBeInstanceOf(Error);
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('two concurrent claims of one candidate for two brands: one is claimed, the other answers null', async () => {
        await h.insert({
          offers: [storedCandidate(h.idOf(ID.candidate), 64212)],
        });

        const answers = await Promise.all([
          h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              null,
            ),
          h
            .port()
            .claimProgram(
              claimFor('brandAbove'),
              attachSetFor(h.idOf(ID.brandAbove)),
              null,
            ),
        ]);

        const won = answers.filter((answer) => answer !== null);
        expect(won).toHaveLength(1);
        expect((await storedCandidateRow())?.brand_id).toStrictEqual(
          (won[0] as unknown as Row).brand_id,
        );
      });

      it('in a run, is not seen outside before the run commits, and is stored when it commits', async () => {
        await h.insert({
          offers: [storedCandidate(h.idOf(ID.candidate), 64213)],
        });
        const before = await h.stored('offers');
        let seenOutside: Row[] | undefined;

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .claimProgram(
              claimFor('brand'),
              attachSetFor(h.idOf(ID.brand)),
              tx,
            );
          seenOutside = await h.stored('offers');
        });

        expect(seenOutside).toStrictEqual(before);
        expect(await storedCandidateRow()).toMatchObject({
          brand_id: h.idOf(ID.brand),
          status: 'approved',
        });
      });

      it('in a run, is gone when the run fails after it', async () => {
        await h.insert({
          offers: [storedCandidate(h.idOf(ID.candidate), 64214)],
        });
        const before = await h.stored('offers');
        const failure = new Error('the run fails after the claim');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await h
              .port()
              .claimProgram(
                claimFor('brand'),
                attachSetFor(h.idOf(ID.brand)),
                tx,
              );
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(await h.stored('offers')).toStrictEqual(before);
      });
    });

    describe('restoreClaimedProgram', () => {
      /** The candidate as an attach without a run left it. */
      const claimed = (extra: Row = {}) =>
        storedCandidate(h.idOf(ID.candidate), 64301, {
          ...attachSetFor(h.idOf(ID.brand)),
          ...extra,
        });
      const restore = {
        set: {
          offer_name: 'Candidate 64301',
          status: 'pending_review',
          disabled: true,
        },
        unset: ['brand_id', 'countries_iso'],
      };

      it('sets and removes the fields on the program as the claim left it, stamps the write time, and answers true', async () => {
        await h.insert({
          offers: [
            claimed(),
            storedCandidate(h.idOf(ID.candidateAbove), 64302, {
              ...attachSetFor(h.idOf(ID.brand)),
            }),
          ],
        });
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .restoreClaimedProgram(
              id('candidate'),
              id('brand'),
              STAMPED_AT,
              restore,
            ),
        ).resolves.toBe(true);

        const after = await h.stored('offers');
        const expected: Row = {
          ...before.find((row) => String(row._id) === ID.candidate),
          ...restore.set,
          updatedAt: WRITTEN_AT,
        };
        delete expected.brand_id;
        delete expected.countries_iso;
        expect(
          after.find((row) => String(row._id) === ID.candidate),
        ).toStrictEqual(expected);
        expect(
          after.find((row) => String(row._id) === ID.candidateAbove),
        ).toStrictEqual(
          before.find((row) => String(row._id) === ID.candidateAbove),
        );
      });

      it('answers false, and writes nothing, when the program changed meanwhile, left the brand, is not approved, or is disabled', async () => {
        const cases: Array<{ extra: Row; claimedAt: Date }> = [
          { extra: {}, claimedAt: WRITTEN_AT },
          { extra: { brand_id: h.idOf(ID.brandAbove) }, claimedAt: STAMPED_AT },
          { extra: { status: 'rejected' }, claimedAt: STAMPED_AT },
          { extra: { disabled: true }, claimedAt: STAMPED_AT },
        ];
        for (const { extra, claimedAt } of cases) {
          await h.reset();
          await h.insert({ offers: [claimed(extra)] });
          const before = await h.stored('offers');

          await expect(
            h
              .port()
              .restoreClaimedProgram(
                id('candidate'),
                id('brand'),
                claimedAt,
                restore,
              ),
          ).resolves.toBe(false);
          expect(await h.stored('offers')).toStrictEqual(before);
        }
      });
    });

    describe('programsSplitFromInvolveDuplicate', () => {
      /** The Involve candidate and its legacy duplicate (no source), with `duplicateExtra` on the duplicate. */
      const seedPair = async (
        duplicateExtra: Row,
        candidateExtra: Row = {},
      ) => {
        const duplicate = storedCandidate(h.idOf(ID.duplicate), CAMPAIGN, {
          ...duplicateExtra,
        });
        delete duplicate.source;
        const candidate = storedCandidate(h.idOf(ID.candidate), CAMPAIGN, {
          ...candidateExtra,
        });
        await h.insert({ offers: [candidate, duplicate] });
        return candidate;
      };

      it('answers the rows whose Involve duplicate is in another brand', async () => {
        const candidate = await seedPair({ brand_id: h.idOf(ID.brandAbove) });

        const split = await h
          .port()
          .programsSplitFromInvolveDuplicate([candidate as never], id('brand'));

        expect([...split]).toEqual([ID.candidate]);
      });

      it('answers none when the duplicate is in no brand or in this one', async () => {
        for (const extra of [
          {},
          { brand_id: null },
          { brand_id: h.idOf(ID.brand) },
        ]) {
          await h.reset();
          const candidate = await seedPair(extra);

          const split = await h
            .port()
            .programsSplitFromInvolveDuplicate(
              [candidate as never],
              id('brand'),
            );

          expect([...split]).toEqual([]);
        }
      });

      it('answers none for a row that is not an Involve row, and for a row with no duplicate', async () => {
        const notInvolve = await seedPair(
          { brand_id: h.idOf(ID.brandAbove) },
          { source: 'optimise' },
        );
        await expect(
          h
            .port()
            .programsSplitFromInvolveDuplicate(
              [notInvolve as never],
              id('brand'),
            ),
        ).resolves.toEqual(new Set());

        await h.reset();
        const alone = storedCandidate(h.idOf(ID.candidate), CAMPAIGN);
        const otherCampaign = storedCandidate(
          h.idOf(ID.duplicate),
          CAMPAIGN + 1,
          {
            brand_id: h.idOf(ID.brandAbove),
          },
        );
        delete otherCampaign.source;
        await h.insert({ offers: [alone, otherCampaign] });
        await expect(
          h
            .port()
            .programsSplitFromInvolveDuplicate([alone as never], id('brand')),
        ).resolves.toEqual(new Set());
      });
    });

    describe('holdInvolveDuplicates', () => {
      const seedPair = async (duplicateExtra: Row) => {
        const duplicate = storedCandidate(h.idOf(ID.duplicate), CAMPAIGN, {
          ...duplicateExtra,
        });
        delete duplicate.source;
        const candidate = storedCandidate(h.idOf(ID.candidate), CAMPAIGN);
        await h.insert({ offers: [candidate, duplicate] });
        return candidate;
      };
      const byId = (rows: Row[], key: keyof typeof ID) =>
        rows.find((row) => String(row._id) === ID[key]);

      it('holds a duplicate in no brand or in this one: only its updatedAt becomes the write time, and answers true', async () => {
        for (const extra of [
          {},
          { brand_id: null },
          { brand_id: h.idOf(ID.brand) },
        ]) {
          await h.reset();
          const candidate = await seedPair(extra);
          const before = await h.stored('offers');

          await expect(
            h
              .port()
              .holdInvolveDuplicates([candidate as never], id('brand'), null),
          ).resolves.toBe(true);

          const after = await h.stored('offers');
          expect(byId(after, 'duplicate')).toStrictEqual({
            ...byId(before, 'duplicate'),
            updatedAt: WRITTEN_AT,
          });
          expect(byId(after, 'candidate')).toStrictEqual(
            byId(before, 'candidate'),
          );
        }
      });

      it('answers false, and writes nothing, when the duplicate is in another brand', async () => {
        const candidate = await seedPair({ brand_id: h.idOf(ID.brandAbove) });
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .holdInvolveDuplicates([candidate as never], id('brand'), null),
        ).resolves.toBe(false);
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('answers true, and writes nothing, for a row that is not an Involve row', async () => {
        const candidate = storedCandidate(h.idOf(ID.candidate), CAMPAIGN, {
          source: 'optimise',
        });
        const duplicate = storedCandidate(h.idOf(ID.duplicate), CAMPAIGN);
        delete duplicate.source;
        await h.insert({ offers: [candidate, duplicate] });
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .holdInvolveDuplicates([candidate as never], id('brand'), null),
        ).resolves.toBe(true);
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('in a run, the hold is not seen outside before the run commits, and is gone when the run fails', async () => {
        const candidate = await seedPair({});
        const before = await h.stored('offers');
        let seenOutside: Row[] | undefined;
        const failure = new Error('the run fails after the hold');

        const error = await rejectionOf(
          h.transactions().run(async (tx) => {
            await expect(
              h
                .port()
                .holdInvolveDuplicates([candidate as never], id('brand'), tx),
            ).resolves.toBe(true);
            seenOutside = await h.stored('offers');
            throw failure;
          }),
        );

        expect(error).toBe(failure);
        expect(seenOutside).toStrictEqual(before);
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('in a run, sees a duplicate the run created in another brand, and answers false', async () => {
        // The legacy row (no source) is attached; the run creates the synced
        // Involve row of the same campaign in another brand.
        const candidate = storedCandidate(h.idOf(ID.candidate), CAMPAIGN);
        delete candidate.source;
        await h.insert({ offers: [candidate] });
        let held: boolean | undefined;

        await h.transactions().run(async (tx) => {
          const duplicate = newManualProgram(
            h.idOf(ID.duplicate),
            h.idOf(ID.brandAbove),
            CAMPAIGN,
          );
          duplicate.source = 'involve';
          await h.port().createProgram(duplicate as never, tx);
          held = await h
            .port()
            .holdInvolveDuplicates([candidate as never], id('brand'), tx);
        });

        expect(held).toBe(false);
      });
    });

    describe('findProgramGoLiveState', () => {
      const GO_LIVE_FIELDS = [
        '_id',
        'status',
        'disabled',
        'cashback_allowed',
        'commission_store',
        'product_type',
        'partner_availability',
        'source',
        'tracking_link',
      ];
      const seed = async () => {
        await h.insert({
          offers: [
            storedHelperProgram(h.idOf(ID.helperBelow), h.idOf(ID.brand), {
              offer_id: 640901,
              status: 'approved',
            }),
            storedHelperProgram(h.idOf(ID.helper), h.idOf(ID.brand)),
            storedHelperProgram(h.idOf(ID.helperAbove), h.idOf(ID.brandAbove), {
              offer_id: 640903,
            }),
          ],
        });
      };

      it('answers that program of that brand with its id and go-live fields only, each as stored', async () => {
        await seed();

        const answer = await h
          .port()
          .findProgramGoLiveState(id('brand'), id('helper'));

        expectPlainRow(answer);
        const stored = (await h.stored('offers')).find(
          (row) => String(row._id) === ID.helper,
        )!;
        expect(answer).toStrictEqual(
          Object.fromEntries(GO_LIVE_FIELDS.map((key) => [key, stored[key]])),
        );
      });

      it('answers only the go-live fields the program has stored', async () => {
        await h.insert({
          offers: [
            {
              _id: h.idOf(ID.helper),
              brand_id: h.idOf(ID.brand),
              offer_id: 640904,
              offer_name: 'Bare program',
              status: 'rejected',
            },
          ],
        });

        await expect(
          h.port().findProgramGoLiveState(id('brand'), id('helper')),
        ).resolves.toStrictEqual({
          _id: h.idOf(ID.helper),
          status: 'rejected',
        });
      });

      it('answers null for a program of another brand, and for an id no program has, between two stored ones', async () => {
        await seed();

        await expect(
          h.port().findProgramGoLiveState(id('brand'), id('helperAbove')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramGoLiveState(id('brandAbove'), id('helper')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramGoLiveState(id('brand'), id('helperBetween')),
        ).resolves.toBeNull();
      });

      it('reads outside any run: a program a run created and has not committed is not seen', async () => {
        let during: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .createProgram(
              newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.brand),
                640905,
              ) as never,
              tx,
            );
          during = await h
            .port()
            .findProgramGoLiveState(id('brand'), id('created'));
        });

        expect(during).toBeNull();
        await expect(
          h.port().findProgramGoLiveState(id('brand'), id('created')),
        ).resolves.toMatchObject({ _id: h.idOf(ID.created), source: 'manual' });
      });
    });

    describe('findProgramMemberRates', () => {
      const RATE_FIELDS = [
        '_id',
        'source',
        'offer_id',
        'commission_store',
        'commissions',
        'product_type',
        'upsize_special_commission',
        'upsize_product_types',
      ];
      const seed = async () => {
        await h.insert({
          offers: [
            storedHelperProgram(h.idOf(ID.helperBelow), h.idOf(ID.brand), {
              offer_id: 640911,
              commission_store: 1,
            }),
            storedHelperProgram(h.idOf(ID.helper), h.idOf(ID.brand)),
            storedHelperProgram(h.idOf(ID.helperAbove), h.idOf(ID.brandAbove), {
              offer_id: 640913,
              commission_store: 2,
            }),
          ],
        });
      };
      const ref = (
        brand: 'brand' | 'brandAbove',
        program: 'helper' | 'helperAbove' | 'helperBetween',
        source?: string,
      ) => ({
        brandId: id(brand),
        programId: id(program),
        ...(source === undefined ? {} : { source: source as never }),
      });

      it('answers that program of that brand with its id and member-rate fields only, each as stored', async () => {
        await seed();

        const answer = await h
          .port()
          .findProgramMemberRates(ref('brand', 'helper'));

        expectPlainRow(answer);
        const stored = (await h.stored('offers')).find(
          (row) => String(row._id) === ID.helper,
        )!;
        expect(answer).toStrictEqual(
          Object.fromEntries(RATE_FIELDS.map((key) => [key, stored[key]])),
        );
      });

      it('with a source, answers the program only when it has that source', async () => {
        await seed();

        await expect(
          h.port().findProgramMemberRates(ref('brand', 'helper', 'impact')),
        ).resolves.toMatchObject({
          _id: h.idOf(ID.helper),
          commission_store: 4.5,
        });
        await expect(
          h.port().findProgramMemberRates(ref('brand', 'helper', 'involve')),
        ).resolves.toBeNull();
      });

      it('answers null for a program of another brand, and for an id no program has, between two stored ones', async () => {
        await seed();

        await expect(
          h.port().findProgramMemberRates(ref('brand', 'helperAbove')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramMemberRates(ref('brandAbove', 'helper')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramMemberRates(ref('brand', 'helperBetween')),
        ).resolves.toBeNull();
      });

      it('reads outside any run: a program a run created and has not committed is not seen', async () => {
        let during: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .createProgram(
              newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.brand),
                640915,
              ) as never,
              tx,
            );
          during = await h.port().findProgramMemberRates({
            brandId: id('brand'),
            programId: id('created'),
          });
        });

        expect(during).toBeNull();
      });
    });

    describe('findImpactProgramForLink', () => {
      const LINK = { trackingLink: IMPACT_LINK, campaignId: IMPACT_CAMPAIGN };
      /**
       * Programs that share one of the three with the link, but must not
       * match. An Impact campaign is unique across brands (the offers'
       * unique keys on source with offer_id and with provider_external_id),
       * so the other brand's Impact program shares only the link.
       */
      const seedDecoys = async () => {
        await h.insert({
          offers: [
            storedImpactProgram(
              h.idOf(ID.impactOtherBrand),
              h.idOf(ID.brandAbove),
              {
                offer_id: 640997,
                tracking_link: IMPACT_LINK,
                provider_external_id: '640997',
              },
            ),
            storedImpactProgram(h.idOf(ID.impactManual), h.idOf(ID.brand), {
              source: 'manual',
              offer_id: IMPACT_CAMPAIGN,
              tracking_link: IMPACT_LINK,
              provider_external_id: String(IMPACT_CAMPAIGN),
            }),
            storedImpactProgram(
              h.idOf(ID.impactNumberProvider),
              h.idOf(ID.brand),
              { offer_id: 640991, provider_external_id: IMPACT_CAMPAIGN },
            ),
            storedImpactProgram(
              h.idOf(ID.impactStringOffer),
              h.idOf(ID.brand),
              {
                offer_id: String(IMPACT_CAMPAIGN),
                provider_external_id: '640992',
              },
            ),
            storedImpactProgram(h.idOf(ID.helperBelow), h.idOf(ID.brand), {
              offer_id: 640993,
              provider_external_id: '640993',
            }),
          ],
        });
      };

      it('answers null when only decoys are stored: another brand, another source, the campaign stored as the other type, and none of the three', async () => {
        await seedDecoys();

        await expect(
          h.port().findImpactProgramForLink(id('brand'), LINK, null),
        ).resolves.toBeNull();
      });

      it('answers the Impact program of the brand with the same tracking link, every stored field, as a plain row', async () => {
        await seedDecoys();
        await h.insert({
          offers: [
            storedImpactProgram(h.idOf(ID.helper), h.idOf(ID.brand), {
              offer_id: 640994,
              provider_external_id: '640994',
              tracking_link: IMPACT_LINK,
            }),
          ],
        });

        const answer = await h
          .port()
          .findImpactProgramForLink(id('brand'), LINK, null);

        expectPlainRow(answer);
        const stored = (await h.stored('offers')).find(
          (row) => String(row._id) === ID.helper,
        );
        expect(answer).toMatchObject(stored!);
      });

      it('answers the Impact program of the brand whose provider id is the campaign as a string', async () => {
        await seedDecoys();
        await h.insert({
          offers: [
            storedImpactProgram(h.idOf(ID.impactByProvider), h.idOf(ID.brand), {
              offer_id: 640995,
              provider_external_id: String(IMPACT_CAMPAIGN),
            }),
          ],
        });

        await expect(
          h.port().findImpactProgramForLink(id('brand'), LINK, null),
        ).resolves.toMatchObject({
          _id: h.idOf(ID.impactByProvider),
          offer_id: 640995,
        });
      });

      it('answers the Impact program of the brand whose offer id is the campaign', async () => {
        await seedDecoys();
        await h.insert({
          offers: [
            storedImpactProgram(h.idOf(ID.impactByOffer), h.idOf(ID.brand), {
              offer_id: IMPACT_CAMPAIGN,
              provider_external_id: '640996',
            }),
          ],
        });

        await expect(
          h.port().findImpactProgramForLink(id('brand'), LINK, null),
        ).resolves.toMatchObject({
          _id: h.idOf(ID.impactByOffer),
          offer_id: IMPACT_CAMPAIGN,
        });
      });

      it("answers the row as the offer schema reads it: the schema's defaults for fields the row lacks", async () => {
        await h.insert({
          offers: [
            {
              _id: h.idOf(ID.helper),
              brand_id: h.idOf(ID.brand),
              offer_id: IMPACT_CAMPAIGN,
              offer_name: 'Bare Impact program',
              source: 'impact',
            },
          ],
        });

        const answer = await h
          .port()
          .findImpactProgramForLink(id('brand'), LINK, null);

        expectPlainRow(answer);
        expect(answer).toMatchObject({
          _id: h.idOf(ID.helper),
          offer_id: IMPACT_CAMPAIGN,
          source: 'impact',
          status: 'approved',
          extra_point: 1,
          competitor_rates: [],
          partner_last_sync_state: 'never',
        });
      });

      it('in a run, sees an Impact program the run created; outside the run, nothing', async () => {
        let inRun: unknown;
        let outside: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h.port().createProgram(
            {
              ...newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.brand),
                IMPACT_CAMPAIGN,
              ),
              source: 'impact',
              provider_external_id: String(IMPACT_CAMPAIGN),
              tracking_link: IMPACT_LINK,
            } as never,
            tx,
          );
          inRun = await h
            .port()
            .findImpactProgramForLink(id('brand'), LINK, tx);
          outside = await h
            .port()
            .findImpactProgramForLink(id('brand'), LINK, null);
        });

        expect(inRun).toMatchObject({
          _id: h.idOf(ID.created),
          source: 'impact',
          offer_id: IMPACT_CAMPAIGN,
        });
        expect(outside).toBeNull();
      });
    });

    describe('listLiveBrandsNamed', () => {
      const MATCH_FIELDS = [
        '_id',
        'brand_name',
        'default_country',
        'shop_slug',
        'shop_visible',
      ];
      const projected = (row: Row) =>
        Object.fromEntries(
          MATCH_FIELDS.filter((key) =>
            Object.prototype.hasOwnProperty.call(row, key),
          ).map((key) => [key, row[key]]),
        );
      const byId = (rows: Row[]) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it('lists the live brands with exactly those names, each with its id and the match fields only, each as stored', async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.bulkBrand), 'bulk-alpha', {
              brand_name: 'Bulk Alpha',
              default_country: 'VN',
              shop_slug: 'bulk-alpha-shop',
              shop_visible: true,
            }),
            // Live, with none of the optional match fields stored.
            storedBrand(h.idOf(ID.bulkBrandAbove), 'bulk-beta', {
              brand_name: 'Bulk Beta',
            }),
            // A disabled brand with a name asked for.
            storedBrand(h.idOf(ID.bulkDisabled), 'bulk-alpha-off', {
              brand_name: 'Bulk Alpha',
              disabled: true,
              shop_slug: 'bulk-alpha-off-shop',
            }),
            // A live brand with a name nobody asked for.
            storedBrand(h.idOf(ID.bulkBrandBelow), 'bulk-delta', {
              brand_name: 'Bulk Delta',
            }),
            // The name asked for, spaced and lower-cased: no trim, no folding.
            storedBrand(h.idOf(ID.bulkSpaced), 'bulk-alpha-spaced', {
              brand_name: ' Bulk Alpha',
            }),
            storedBrand(h.idOf(ID.bulkLower), 'bulk-alpha-lower', {
              brand_name: 'bulk alpha',
            }),
          ],
        });
        // A brand asked for with no stored `disabled`.
        const noDisabled = storedBrand(
          h.idOf(ID.bulkNoDisabled),
          'bulk-gamma',
          {
            brand_name: 'Bulk Gamma',
          },
        );
        delete noDisabled.disabled;
        await h.insert({ brands: [noDisabled] });

        const answer = await h
          .port()
          .listLiveBrandsNamed(['Bulk Alpha', 'Bulk Beta', 'Bulk Gamma']);

        answer.forEach((row) => expectPlainRow(row));
        const stored = await h.stored('brands');
        const wanted = stored.filter((row) =>
          [ID.bulkBrand, ID.bulkBrandAbove].includes(String(row._id)),
        );
        expect(byId(answer as unknown as Row[])).toStrictEqual(
          wanted.map(projected),
        );
        expect(byId(answer as unknown as Row[])[1]).toStrictEqual({
          _id: h.idOf(ID.bulkBrandAbove),
          brand_name: 'Bulk Beta',
          default_country: 'TH',
        });
      });

      it('lists both live brands that share one name, and none for an empty list of names', async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.bulkBrand), 'bulk-twin-one', {
              brand_name: 'Bulk Twin',
            }),
            storedBrand(h.idOf(ID.bulkBrandAbove), 'bulk-twin-two', {
              brand_name: 'Bulk Twin',
            }),
          ],
        });

        const twins = await h.port().listLiveBrandsNamed(['Bulk Twin']);
        expect(twins.map((row) => String(row._id)).sort()).toStrictEqual([
          ID.bulkBrand,
          ID.bulkBrandAbove,
        ]);
        await expect(h.port().listLiveBrandsNamed([])).resolves.toStrictEqual(
          [],
        );
      });
    });

    describe('listImpactProgramsOfBrands', () => {
      const BULK_FIELDS = [
        '_id',
        'brand_id',
        'tracking_link',
        'provider_external_id',
        'offer_id',
        'fee_mode',
      ];
      const projected = (row: Row) =>
        Object.fromEntries(
          BULK_FIELDS.filter((key) =>
            Object.prototype.hasOwnProperty.call(row, key),
          ).map((key) => [key, row[key]]),
        );
      const seed = async () => {
        const withoutProviderId = storedImpactProgram(
          h.idOf(ID.bulkProgramAbove),
          h.idOf(ID.brandAbove),
          {
            offer_id: 641202,
            tracking_link: 'https://example.sjv.io/c/111/222/641202',
            fee_mode: 'manual',
            disabled: true,
          },
        );
        delete withoutProviderId.provider_external_id;
        await h.insert({
          offers: [
            // The brand's Impact program, every bulk field stored, and more.
            storedImpactProgram(h.idOf(ID.bulkProgram), h.idOf(ID.brand), {
              offer_id: 641201,
              provider_external_id: '641201',
              tracking_link: 'https://example.sjv.io/c/111/222/641201',
              fee_mode: 'auto',
              commission_store: 4.5,
            }),
            // The other brand's Impact program: disabled, manual fee, no provider id.
            withoutProviderId,
            // The brand's program of another source.
            {
              ...storedProgram(h.idOf(ID.bulkProgramBelow), h.idOf(ID.brand)),
              offer_id: 641203,
            },
            // An Impact program of a brand not asked for.
            storedImpactProgram(
              h.idOf(ID.bulkProgramBetween),
              h.idOf(ID.brandBetween),
              {
                offer_id: 641204,
                provider_external_id: '641204',
              },
            ),
          ],
        });
      };

      it('lists the Impact programs of those brands, disabled or not, each with its id and the bulk fields only, each as stored', async () => {
        await seed();

        const answer = await h
          .port()
          .listImpactProgramsOfBrands([id('brand'), id('brandAbove')]);

        answer.forEach((row) => expectPlainRow(row));
        const stored = await h.stored('offers');
        expect(
          [...(answer as unknown as Row[])].sort((a, b) =>
            String(a._id).localeCompare(String(b._id)),
          ),
        ).toStrictEqual(
          stored
            .filter((row) =>
              [ID.bulkProgram, ID.bulkProgramAbove].includes(String(row._id)),
            )
            .map(projected),
        );
        expect(
          answer.find((row) => String(row._id) === ID.bulkProgram),
        ).toStrictEqual({
          _id: h.idOf(ID.bulkProgram),
          brand_id: h.idOf(ID.brand),
          tracking_link: 'https://example.sjv.io/c/111/222/641201',
          provider_external_id: '641201',
          offer_id: 641201,
          fee_mode: 'auto',
        });
      });

      it('lists none for an empty list of brands, and none for a brand with no Impact program', async () => {
        await seed();

        await expect(
          h.port().listImpactProgramsOfBrands([]),
        ).resolves.toStrictEqual([]);
        await expect(
          h.port().listImpactProgramsOfBrands([id('brandBelow')]),
        ).resolves.toStrictEqual([]);
      });

      it('reads outside any run: an Impact program a run created and has not committed is not seen', async () => {
        let during: unknown = 'not read';

        await h.transactions().run(async (tx) => {
          await h.port().createProgram(
            {
              ...newManualProgram(h.idOf(ID.created), h.idOf(ID.brand), 641205),
              source: 'impact',
            } as never,
            tx,
          );
          during = await h.port().listImpactProgramsOfBrands([id('brand')]);
        });

        expect(during).toStrictEqual([]);
        expect(
          (await h.port().listImpactProgramsOfBrands([id('brand')])).map(
            (row) => String(row._id),
          ),
        ).toStrictEqual([ID.created]);
      });
    });

    describe('findBrandDefaultCountry', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'country-below', {
              default_country: 'MY',
            }),
            storedBrand(h.idOf(ID.brand), 'country-brand', {
              default_country: 'VN',
              disabled: true,
            }),
            storedBrand(h.idOf(ID.brandAbove), 'country-above', {
              default_country: 'SG',
            }),
          ],
        });
      };

      it('answers that brand, disabled or not, with its id and default country only', async () => {
        await seed();

        const answer = await h.port().findBrandDefaultCountry(id('brand'));

        expectPlainRow(answer);
        expect(answer).toStrictEqual({
          _id: h.idOf(ID.brand),
          default_country: 'VN',
        });
      });

      it('answers its id only when it has no default country stored, and null for an id no brand has, between two stored ones', async () => {
        await seed();
        const bare = storedBrand(h.idOf(ID.bulkBrand), 'country-bare');
        delete bare.default_country;
        await h.insert({ brands: [bare] });

        await expect(
          h.port().findBrandDefaultCountry(id('bulkBrand')),
        ).resolves.toStrictEqual({ _id: h.idOf(ID.bulkBrand) });
        await expect(
          h.port().findBrandDefaultCountry(id('brandBetween')),
        ).resolves.toBeNull();
      });
    });

    describe('isShopSlugHeldByAnother', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            storedBrand(h.idOf(ID.brandBelow), 'slug-below', {
              shop_slug: 'held-live',
            }),
            storedBrand(h.idOf(ID.brand), 'slug-brand', {
              shop_slug: 'own-slug',
            }),
            storedBrand(h.idOf(ID.brandAbove), 'slug-above', {
              shop_slug: 'held-off',
              disabled: true,
            }),
          ],
        });
      };

      it('answers true for a slug another brand holds, disabled or not', async () => {
        await seed();

        await expect(
          h.port().isShopSlugHeldByAnother('held-live', id('brand')),
        ).resolves.toBe(true);
        await expect(
          h.port().isShopSlugHeldByAnother('held-off', id('brand')),
        ).resolves.toBe(true);
        await expect(
          h.port().isShopSlugHeldByAnother('own-slug', id('brandBelow')),
        ).resolves.toBe(true);
      });

      it('answers false for a slug only that brand holds, and for a slug no brand holds', async () => {
        await seed();

        await expect(
          h.port().isShopSlugHeldByAnother('own-slug', id('brand')),
        ).resolves.toBe(false);
        await expect(
          h.port().isShopSlugHeldByAnother('held-live', id('brandBelow')),
        ).resolves.toBe(false);
        await expect(
          h.port().isShopSlugHeldByAnother('free-slug', id('brand')),
        ).resolves.toBe(false);
      });
    });

    describe('setImpactProgramRates', () => {
      const RATES = {
        commissions: [{ Commission: '9%', type: 'percent' }],
        commission_store: 6.3,
      };
      const ref = (
        brand: 'brand' | 'brandAbove',
        program: keyof typeof ID,
        feeMode?: 'manual' | 'not-manual',
      ) => ({
        brandId: id(brand),
        programId: id(program),
        ...(feeMode === undefined ? {} : { feeMode }),
      });
      const storedRow = async (key: keyof typeof ID) =>
        (await h.stored('offers')).find((row) => String(row._id) === ID[key]);
      const seed = async () => {
        await h.insert({
          offers: [
            storedHelperProgram(h.idOf(ID.bulkProgramBelow), h.idOf(ID.brand), {
              offer_id: 641211,
              commission_store: 1.5,
            }),
            storedHelperProgram(h.idOf(ID.bulkProgram), h.idOf(ID.brand), {
              offer_id: 641212,
              fee_mode: 'auto',
            }),
            // Another brand's Impact program.
            storedHelperProgram(
              h.idOf(ID.bulkProgramAbove),
              h.idOf(ID.brandAbove),
              { offer_id: 641213, commission_store: 2.5 },
            ),
            // The brand's program with another source.
            storedHelperProgram(
              h.idOf(ID.bulkProgramBetween),
              h.idOf(ID.brand),
              { offer_id: 641214, source: 'involve' },
            ),
          ],
        });
      };

      it('sets the rates on that Impact program of that brand, stamps the write time, keeps its other fields, and answers it as stored before the write', async () => {
        await seed();
        const before = await h.stored('offers');

        const answer = await h
          .port()
          .setImpactProgramRates(ref('brand', 'bulkProgram'), RATES);

        expectPlainRow(answer);
        const beforeRow = before.find(
          (row) => String(row._id) === ID.bulkProgram,
        )!;
        expect(answer).toStrictEqual(beforeRow);
        expect(beforeRow.commission_store).toBe(4.5);
        expect(beforeRow.updatedAt).toStrictEqual(STAMPED_AT);
        const after = await h.stored('offers');
        expect(
          after.find((row) => String(row._id) === ID.bulkProgram),
        ).toStrictEqual({ ...beforeRow, ...RATES, updatedAt: WRITTEN_AT });
        expect(
          after.filter((row) => String(row._id) !== ID.bulkProgram),
        ).toStrictEqual(
          before.filter((row) => String(row._id) !== ID.bulkProgram),
        );
      });

      it('answers null, and writes nothing, for a program of another brand, another source, or an id no program has', async () => {
        await seed();
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .setImpactProgramRates(ref('brand', 'bulkProgramAbove'), RATES),
        ).resolves.toBeNull();
        await expect(
          h
            .port()
            .setImpactProgramRates(ref('brandAbove', 'bulkProgram'), RATES),
        ).resolves.toBeNull();
        await expect(
          h
            .port()
            .setImpactProgramRates(ref('brand', 'bulkProgramBetween'), RATES),
        ).resolves.toBeNull();
        await expect(
          h.port().setImpactProgramRates(ref('brand', 'helperBetween'), RATES),
        ).resolves.toBeNull();
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('with not-manual, writes a program whose fee mode is auto or not stored and never a manual one; with manual, only a manual one', async () => {
        await h.insert({
          offers: [
            // No fee mode stored (the helper program has none).
            storedHelperProgram(h.idOf(ID.helper), h.idOf(ID.brand), {
              offer_id: 641215,
              commission_store: 3.5,
            }),
            storedHelperProgram(h.idOf(ID.helperAbove), h.idOf(ID.brand), {
              offer_id: 641216,
              fee_mode: 'manual',
              commission_store: 7.5,
            }),
            storedHelperProgram(h.idOf(ID.helperBelow), h.idOf(ID.brand), {
              offer_id: 641217,
              fee_mode: 'auto',
              commission_store: 8.5,
            }),
          ],
        });
        const partnerOnly = { commissions: RATES.commissions };

        await expect(
          h
            .port()
            .setImpactProgramRates(
              ref('brand', 'helperAbove', 'not-manual'),
              RATES,
            ),
        ).resolves.toBeNull();
        expect((await storedRow('helperAbove'))?.commission_store).toBe(7.5);
        await expect(
          h
            .port()
            .setImpactProgramRates(
              ref('brand', 'helperBelow', 'manual'),
              RATES,
            ),
        ).resolves.toBeNull();
        expect((await storedRow('helperBelow'))?.commission_store).toBe(8.5);

        await expect(
          h
            .port()
            .setImpactProgramRates(ref('brand', 'helper', 'not-manual'), RATES),
        ).resolves.toMatchObject({ commission_store: 3.5 });
        expect(await storedRow('helper')).toMatchObject({
          ...RATES,
          updatedAt: WRITTEN_AT,
        });
        await expect(
          h
            .port()
            .setImpactProgramRates(
              ref('brand', 'helperBelow', 'not-manual'),
              RATES,
            ),
        ).resolves.toMatchObject({ commission_store: 8.5 });
        expect((await storedRow('helperBelow'))?.commission_store).toBe(6.3);
        await expect(
          h
            .port()
            .setImpactProgramRates(
              ref('brand', 'helperAbove', 'manual'),
              partnerOnly,
            ),
        ).resolves.toMatchObject({ commission_store: 7.5 });
        expect(await storedRow('helperAbove')).toMatchObject({
          commission_store: 7.5,
          commissions: RATES.commissions,
          updatedAt: WRITTEN_AT,
        });
      });

      it('rejects a value the offer schema refuses, and writes nothing', async () => {
        await seed();
        const before = await h.stored('offers');

        const error = await rejectionOf(
          h.port().setImpactProgramRates(ref('brand', 'bulkProgram'), {
            ...RATES,
            fee_mode: 'sideways',
          }),
        );

        expect((error as Error).name).toBe('ValidationError');
        expect((error as Error).message).toContain('fee_mode');
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('writes outside any run: a program a run created and has not committed is not matched, and stays as the run wrote it', async () => {
        let during: unknown = 'not written';

        await h.transactions().run(async (tx) => {
          await h.port().createProgram(
            {
              ...newManualProgram(h.idOf(ID.created), h.idOf(ID.brand), 641218),
              source: 'impact',
            } as never,
            tx,
          );
          during = await h
            .port()
            .setImpactProgramRates(ref('brand', 'created'), RATES);
        });

        expect(during).toBeNull();
        expect(await storedRow('created')).toMatchObject({
          commission_store: 0,
          commissions: [],
        });
      });
    });

    describe('findWholeBrand (Part 13)', () => {
      const seed = async () => {
        await h.insert({
          brands: [
            // Stored first, so a read that drops the id would answer it.
            storedBrand(h.idOf(ID.saveBrandBelow), 'save-below', {
              brand_name: 'Save Below',
              default_country: 'MY',
            }),
            storedBrand(h.idOf(ID.saveBrand), 'save-brand', {
              brand_name: 'Save Brand',
              default_country: 'VN',
              disabled: true,
              description: 'A disabled brand, read whole',
              shop_slug: 'save-brand-shop',
              route_mode: 'route-priority',
            }),
            storedBrand(h.idOf(ID.saveBrandAbove), 'save-above', {
              brand_name: 'Save Above',
              default_country: 'SG',
            }),
          ],
        });
      };

      it('answers that brand, disabled or not, every stored field as stored', async () => {
        await seed();

        const answer = await h.port().findWholeBrand(id('saveBrand'));

        expectPlainRow(answer);
        const stored = (await h.stored('brands')).find(
          (row) => String(row._id) === ID.saveBrand,
        );
        expect(answer).toStrictEqual(stored);
        expect(answer).toMatchObject({
          _id: h.idOf(ID.saveBrand),
          brand_name: 'Save Brand',
          disabled: true,
          description: 'A disabled brand, read whole',
          updatedAt: STAMPED_AT,
        });
      });

      it('answers a brand with no stored disabled as stored, and null for an id between two stored ones', async () => {
        await seed();
        const bare = storedBrand(h.idOf(ID.saveBrandBetween), 'save-bare', {
          brand_name: 'Save Bare',
        });
        delete bare.disabled;
        await h.insert({ brands: [bare] });

        const answer = await h.port().findWholeBrand(id('saveBrandBetween'));
        expect(answer).toStrictEqual(
          (await h.stored('brands')).find(
            (row) => String(row._id) === ID.saveBrandBetween,
          ),
        );
        expect(answer).not.toHaveProperty('disabled');
        await h.reset();
        await seed();
        await expect(
          h.port().findWholeBrand(id('saveBrandBetween')),
        ).resolves.toBeNull();
      });
    });

    describe('findProgramSource (Part 13)', () => {
      const seed = async () => {
        await h.insert({
          offers: [
            // Same brand, another source, stored first.
            {
              ...storedProgram(
                h.idOf(ID.saveProgramBelow),
                h.idOf(ID.saveBrand),
              ),
              source: 'involve',
            },
            {
              ...storedProgram(h.idOf(ID.saveProgram), h.idOf(ID.saveBrand)),
              source: 'accesstrade',
              tracking_link: 'https://track.example/source',
            },
            {
              ...storedProgram(
                h.idOf(ID.saveProgramAbove),
                h.idOf(ID.saveBrand),
              ),
              source: 'impact',
            },
            // Another brand's program.
            {
              ...storedProgram(
                h.idOf(ID.saveProgramOther),
                h.idOf(ID.saveBrandAbove),
              ),
              source: 'optimise',
            },
          ],
        });
      };

      it('answers that program of that brand with its id and source only', async () => {
        await seed();

        const answer = await h
          .port()
          .findProgramSource(id('saveBrand'), id('saveProgram'));

        expectPlainRow(answer);
        expect(answer).toStrictEqual({
          _id: h.idOf(ID.saveProgram),
          source: 'accesstrade',
        });
      });

      it('answers null for a program of another brand, and for an id between two stored ones', async () => {
        await seed();

        await expect(
          h.port().findProgramSource(id('saveBrand'), id('saveProgramOther')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramSource(id('saveBrandAbove'), id('saveProgram')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramSource(id('saveBrand'), id('saveProgramBetween')),
        ).resolves.toBeNull();
      });

      it('answers its id only for a program with no source stored', async () => {
        const bare = storedProgram(
          h.idOf(ID.saveProgram),
          h.idOf(ID.saveBrand),
        );
        delete bare.source;
        await h.insert({ offers: [bare] });

        await expect(
          h.port().findProgramSource(id('saveBrand'), id('saveProgram')),
        ).resolves.toStrictEqual({ _id: h.idOf(ID.saveProgram) });
      });
    });

    describe('findProgramTerms (Part 13)', () => {
      const TERMS_FIELDS = [
        '_id',
        'source',
        'offer_id',
        'max_cap',
        'commission_store',
        'currency',
        'cap_currency',
        'upsize_max_cap',
      ];
      const projected = (row: Row) =>
        Object.fromEntries(
          TERMS_FIELDS.filter((key) =>
            Object.prototype.hasOwnProperty.call(row, key),
          ).map((key) => [key, row[key]]),
        );
      const seed = async () => {
        await h.insert({
          offers: [
            // Same brand, other terms, stored first.
            storedHelperProgram(
              h.idOf(ID.saveProgramBelow),
              h.idOf(ID.saveBrand),
              {
                offer_id: 641301,
                max_cap: 40,
                commission_store: 1.5,
                currency: 'MYR',
              },
            ),
            storedHelperProgram(h.idOf(ID.saveProgram), h.idOf(ID.saveBrand), {
              offer_id: 641302,
              max_cap: 120,
              commission_store: 4.5,
              currency: 'USD',
              cap_currency: 'THB',
              upsize_max_cap: 300,
            }),
            // Another brand's program.
            storedHelperProgram(
              h.idOf(ID.saveProgramOther),
              h.idOf(ID.saveBrandAbove),
              { offer_id: 641303, max_cap: 70, commission_store: 2.5 },
            ),
          ],
        });
      };

      it('answers that program of that brand with its id and the terms fields only, each as stored', async () => {
        await seed();

        const answer = await h
          .port()
          .findProgramTerms(id('saveBrand'), id('saveProgram'));

        expectPlainRow(answer);
        const stored = (await h.stored('offers')).find(
          (row) => String(row._id) === ID.saveProgram,
        )!;
        expect(answer).toStrictEqual(projected(stored));
        expect(answer).toStrictEqual({
          _id: h.idOf(ID.saveProgram),
          source: 'impact',
          offer_id: 641302,
          max_cap: 120,
          commission_store: 4.5,
          currency: 'USD',
          cap_currency: 'THB',
          upsize_max_cap: 300,
        });
      });

      it('answers each value exactly as stored: a cap or rate stored as text stays text, a null stays null, and a field not stored stays absent', async () => {
        await h.insert({
          offers: [
            {
              _id: h.idOf(ID.saveProgram),
              brand_id: h.idOf(ID.saveBrand),
              offer_name: 'Legacy terms',
              source: 'manual',
              offer_id: 'legacy-641304',
              max_cap: '5',
              commission_store: '4.5',
              cap_currency: null,
            },
          ],
        });

        await expect(
          h.port().findProgramTerms(id('saveBrand'), id('saveProgram')),
        ).resolves.toStrictEqual({
          _id: h.idOf(ID.saveProgram),
          source: 'manual',
          offer_id: 'legacy-641304',
          max_cap: '5',
          commission_store: '4.5',
          cap_currency: null,
        });
      });

      it('answers null for a program of another brand, and for an id between two stored ones', async () => {
        await seed();

        await expect(
          h.port().findProgramTerms(id('saveBrand'), id('saveProgramOther')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramTerms(id('saveBrandAbove'), id('saveProgram')),
        ).resolves.toBeNull();
        await expect(
          h.port().findProgramTerms(id('saveBrand'), id('saveProgramAbove')),
        ).resolves.toBeNull();
      });
    });

    describe('setProgramOfBrand (Part 13)', () => {
      /** Every field the integration save can set, each unlike its seed. */
      const SAVE = {
        tracking_link: 'https://track.example/saved',
        partner_availability: 'unavailable',
        partner_hidden_reason: null,
        partner_hidden_by_label: null,
        commission_store: 6.3,
        max_cap: 250,
        status: 'approved',
        disabled: false,
        cap_currency: null,
      };
      const storedRow = async (key: keyof typeof ID) =>
        (await h.stored('offers')).find((row) => String(row._id) === ID[key]);
      const seed = async () => {
        await h.insert({
          offers: [
            // Same brand, stored first: a write that drops the id lands here.
            storedHelperProgram(
              h.idOf(ID.saveProgramBelow),
              h.idOf(ID.saveBrand),
              { offer_id: 641311, commission_store: 1.5, max_cap: 40 },
            ),
            storedHelperProgram(h.idOf(ID.saveProgram), h.idOf(ID.saveBrand), {
              offer_id: 641312,
              partner_availability: 'available',
              partner_hidden_reason: 'link_paused',
              partner_hidden_by_label: 'Ops',
              cap_currency: 'USD',
            }),
            // Another brand's program.
            storedHelperProgram(
              h.idOf(ID.saveProgramOther),
              h.idOf(ID.saveBrandAbove),
              { offer_id: 641313, commission_store: 2.5 },
            ),
          ],
        });
      };

      it('sets the fields on that program of that brand, stamps the write time, keeps its other fields, and answers it after the write', async () => {
        await seed();
        const before = await h.stored('offers');
        const beforeRow = before.find(
          (row) => String(row._id) === ID.saveProgram,
        )!;
        // Each field the save sets is stored with another value first.
        expect(beforeRow).toMatchObject({
          tracking_link: 'https://track.example/helper',
          partner_availability: 'available',
          partner_hidden_reason: 'link_paused',
          partner_hidden_by_label: 'Ops',
          commission_store: 4.5,
          max_cap: 100,
          status: 'pending_review',
          disabled: true,
          cap_currency: 'USD',
          updatedAt: STAMPED_AT,
        });

        const answer = await h
          .port()
          .setProgramOfBrand(id('saveBrand'), id('saveProgram'), SAVE);

        expectPlainRow(answer);
        const after = await h.stored('offers');
        const written = after.find((row) => String(row._id) === ID.saveProgram);
        expect(written).toStrictEqual({
          ...beforeRow,
          ...SAVE,
          updatedAt: WRITTEN_AT,
        });
        expect(answer).toMatchObject(written!);
        expect(answer).toMatchObject({
          _id: h.idOf(ID.saveProgram),
          tracking_link: 'https://track.example/saved',
          partner_availability: 'unavailable',
          partner_hidden_reason: null,
          partner_hidden_by_label: null,
          commission_store: 6.3,
          max_cap: 250,
          status: 'approved',
          disabled: false,
          cap_currency: null,
          updatedAt: WRITTEN_AT,
        });
        expect(
          after.filter((row) => String(row._id) !== ID.saveProgram),
        ).toStrictEqual(
          before.filter((row) => String(row._id) !== ID.saveProgram),
        );
      });

      it('writes a zero and a false as given', async () => {
        await seed();

        const answer = await h
          .port()
          .setProgramOfBrand(id('saveBrand'), id('saveProgram'), {
            max_cap: 0,
            commission_store: 0,
            disabled: false,
          });

        expect(answer).toMatchObject({
          max_cap: 0,
          commission_store: 0,
          disabled: false,
        });
        expect(await storedRow('saveProgram')).toMatchObject({
          max_cap: 0,
          commission_store: 0,
          disabled: false,
          updatedAt: WRITTEN_AT,
        });
      });

      it("answers the row as the offer schema reads it: the schema's defaults for fields the row lacks", async () => {
        await h.insert({
          offers: [
            {
              _id: h.idOf(ID.saveProgram),
              brand_id: h.idOf(ID.saveBrand),
              offer_id: 641314,
              offer_name: 'Bare program',
              source: 'manual',
            },
          ],
        });

        const answer = await h
          .port()
          .setProgramOfBrand(id('saveBrand'), id('saveProgram'), {
            commission_store: 2,
          });

        expectPlainRow(answer);
        expect(answer).toMatchObject({
          _id: h.idOf(ID.saveProgram),
          commission_store: 2,
          status: 'approved',
          extra_point: 1,
          competitor_rates: [],
          upsize_max_cap: null,
          partner_last_sync_state: 'never',
        });
        const stored = await storedRow('saveProgram');
        expect(stored).not.toHaveProperty('extra_point');
        expect(stored).not.toHaveProperty('upsize_max_cap');
      });

      it('answers null, and writes nothing, for a program of another brand, or an id no program has', async () => {
        await seed();
        const before = await h.stored('offers');

        await expect(
          h
            .port()
            .setProgramOfBrand(id('saveBrand'), id('saveProgramOther'), SAVE),
        ).resolves.toBeNull();
        await expect(
          h
            .port()
            .setProgramOfBrand(id('saveBrandAbove'), id('saveProgram'), SAVE),
        ).resolves.toBeNull();
        await expect(
          h
            .port()
            .setProgramOfBrand(id('saveBrand'), id('saveProgramBetween'), SAVE),
        ).resolves.toBeNull();
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('rejects a value the offer schema refuses, and writes nothing', async () => {
        await seed();
        const before = await h.stored('offers');

        const error = await rejectionOf(
          h.port().setProgramOfBrand(id('saveBrand'), id('saveProgram'), {
            commission_store: 7,
            partner_availability: 'sideways',
          }),
        );

        expect((error as Error).name).toBe('ValidationError');
        expect((error as Error).message).toContain('partner_availability');
        expect(await h.stored('offers')).toStrictEqual(before);
      });

      it('two saves of different fields, started together, both land: neither puts back the field the other wrote', async () => {
        await seed();
        let open!: () => void;
        const barrier = new Promise<void>((resolve) => {
          open = resolve;
        });
        const worker = async (set: Record<string, unknown>) => {
          await barrier;
          return h
            .port()
            .setProgramOfBrand(id('saveBrand'), id('saveProgram'), set);
        };
        const rateSave = worker({ commission_store: 6.3 });
        const capSave = worker({ max_cap: 250 });
        open();

        const [rateAnswer, capAnswer] = await Promise.all([rateSave, capSave]);

        expect(rateAnswer).toMatchObject({ commission_store: 6.3 });
        expect(capAnswer).toMatchObject({ max_cap: 250 });
        expect(await storedRow('saveProgram')).toMatchObject({
          commission_store: 6.3,
          max_cap: 250,
          updatedAt: WRITTEN_AT,
        });
      });

      it('the same save sent twice leaves the program as the first left it, and answers it the same way both times', async () => {
        await seed();

        const first = await h
          .port()
          .setProgramOfBrand(id('saveBrand'), id('saveProgram'), SAVE);
        const afterFirst = await h.stored('offers');
        const second = await h
          .port()
          .setProgramOfBrand(id('saveBrand'), id('saveProgram'), SAVE);

        expect(second).toStrictEqual(first);
        expect(await h.stored('offers')).toStrictEqual(afterFirst);
      });

      it('writes outside any run: a program a run created and has not committed is not matched, and stays as the run wrote it', async () => {
        let during: unknown = 'not written';

        await h.transactions().run(async (tx) => {
          await h
            .port()
            .createProgram(
              newManualProgram(
                h.idOf(ID.created),
                h.idOf(ID.saveBrand),
                641315,
              ) as never,
              tx,
            );
          during = await h
            .port()
            .setProgramOfBrand(id('saveBrand'), id('created'), {
              commission_store: 6.3,
            });
        });

        expect(during).toBeNull();
        expect(await storedRow('created')).toMatchObject({
          commission_store: 0,
        });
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

      it("findLiveBrand rejects with the store's error, never null, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.findLiveBrand(id('brand'), tx),
        );
      });

      it("createProgram rejects with the store's error, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.createProgram(
            newManualProgram(
              h.idOf(ID.created),
              h.idOf(ID.brand),
              64401,
            ) as never,
            tx,
          ),
        );
      });

      it("findProgramOfSource rejects with the store's error, never null, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.findProgramOfSource(id('candidate'), 'involve', tx),
        );
      });

      it("claimProgram rejects with the store's error, never null, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.claimProgram(
            {
              programId: id('candidate'),
              source: 'involve' as const,
              brandId: id('brand'),
              onlyWithoutCashbackAnswer: false,
            },
            attachSetFor(h.idOf(ID.brand)),
            tx,
          ),
        );
      });

      it("restoreClaimedProgram rejects with the store's error, never false", async () => {
        const error = await rejectionOf(
          h
            .brokenPort()
            .restoreClaimedProgram(id('candidate'), id('brand'), STAMPED_AT, {
              set: { status: 'pending_review' },
              unset: ['brand_id'],
            }),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("programsSplitFromInvolveDuplicate rejects with the store's error, never an empty set", async () => {
        const error = await rejectionOf(
          h
            .brokenPort()
            .programsSplitFromInvolveDuplicate(
              [storedCandidate(h.idOf(ID.candidate), CAMPAIGN) as never],
              id('brand'),
            ),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("holdInvolveDuplicates rejects with the store's error, never true or false, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.holdInvolveDuplicates(
            [storedCandidate(h.idOf(ID.candidate), CAMPAIGN) as never],
            id('brand'),
            tx,
          ),
        );
      });

      it("findProgramGoLiveState rejects with the store's error, never null", async () => {
        const error = await rejectionOf(
          h.brokenPort().findProgramGoLiveState(id('brand'), id('helper')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("findProgramMemberRates rejects with the store's error, never null, with and without a source", async () => {
        const without = await rejectionOf(
          h.brokenPort().findProgramMemberRates({
            brandId: id('brand'),
            programId: id('helper'),
          }),
        );
        expect(h.isStoreDownError(without)).toBe(true);

        const withSource = await rejectionOf(
          h.brokenPort().findProgramMemberRates({
            brandId: id('brand'),
            programId: id('helper'),
            source: 'impact',
          }),
        );
        expect(h.isStoreDownError(withSource)).toBe(true);
      });

      it("findImpactProgramForLink rejects with the store's error, never null, outside a run and in one", async () => {
        await rejectsBothWays((port, tx) =>
          port.findImpactProgramForLink(
            id('brand'),
            { trackingLink: IMPACT_LINK, campaignId: IMPACT_CAMPAIGN },
            tx,
          ),
        );
      });

      it("listLiveBrandsNamed rejects with the store's error, never an empty list", async () => {
        const error = await rejectionOf(
          h.brokenPort().listLiveBrandsNamed(['Bulk Alpha']),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("listImpactProgramsOfBrands rejects with the store's error, never an empty list", async () => {
        const error = await rejectionOf(
          h.brokenPort().listImpactProgramsOfBrands([id('brand')]),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("findBrandDefaultCountry rejects with the store's error, never null", async () => {
        const error = await rejectionOf(
          h.brokenPort().findBrandDefaultCountry(id('brand')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("isShopSlugHeldByAnother rejects with the store's error, never false", async () => {
        const error = await rejectionOf(
          h.brokenPort().isShopSlugHeldByAnother('held-live', id('brand')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("setImpactProgramRates rejects with the store's error, never null, with and without a fee mode", async () => {
        for (const feeMode of [undefined, 'not-manual', 'manual'] as const) {
          const error = await rejectionOf(
            h.brokenPort().setImpactProgramRates(
              {
                brandId: id('brand'),
                programId: id('bulkProgram'),
                ...(feeMode === undefined ? {} : { feeMode }),
              },
              { commission_store: 6.3 },
            ),
          );
          expect(h.isStoreDownError(error)).toBe(true);
        }
      });

      it("findWholeBrand rejects with the store's error, never null (Part 13)", async () => {
        const error = await rejectionOf(
          h.brokenPort().findWholeBrand(id('saveBrand')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("findProgramSource rejects with the store's error, never null (Part 13)", async () => {
        const error = await rejectionOf(
          h.brokenPort().findProgramSource(id('saveBrand'), id('saveProgram')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("findProgramTerms rejects with the store's error, never null (Part 13)", async () => {
        const error = await rejectionOf(
          h.brokenPort().findProgramTerms(id('saveBrand'), id('saveProgram')),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });

      it("setProgramOfBrand rejects with the store's error, never null (Part 13)", async () => {
        const error = await rejectionOf(
          h.brokenPort().setProgramOfBrand(id('saveBrand'), id('saveProgram'), {
            commission_store: 6.3,
          }),
        );

        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
