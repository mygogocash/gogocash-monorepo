import path from 'node:path';
import type { Pool } from 'pg';

import type { TestPostgres } from 'src/test-support/local-postgres';

import {
  bootPgOfferSchema,
  describePgOfferRecorded,
  insertPgTopBrandConfig,
  insertPgTopBrandOffer,
  loggerWarnLog,
  pgOfferRecordedServiceCalls,
  withRefusedPgWrites,
} from './testing/postgres-offer-recording-kit';
import {
  mirrorTopBrandExtraStore,
  syncTopBrandMembership,
} from './top-brand-membership';
import { PostgresTopBrandMembershipAdapter } from './top-brand-membership.postgres.adapter';

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const CONFIGS = 'top_brand_configs';
const OFFERS = 'offers';

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';
const D = '665f0c0ffee0000000000a04';
const E = '665f0c0ffee0000000000a05';

type Entry = { offerId: string; brandId?: string; cashback?: string };
type ConfigSeed = {
  id: string;
  market?: string;
  brands?: Entry[] | null;
  brandsDesktop?: Entry[] | null;
  brandsMobile?: Entry[] | null;
};
type OfferSeed = {
  id: string;
  name: string;
  extraStore?: boolean;
};
type Seed = { configs?: ConfigSeed[]; offers?: OfferSeed[] };

function entry(offerId: string): Entry {
  return { offerId, cashback: '' };
}

function filler(n: number): Entry[] {
  return Array.from({ length: n }, (_, i) =>
    entry(`665f0c0ffee00000000b${i.toString(16).padStart(4, '0')}`),
  );
}

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return { resolved: true };
  } catch (error) {
    const failure = error as Error & { getStatus?: () => number };
    return {
      threw: {
        name: failure.constructor.name,
        message: failure.message,
        status:
          typeof failure.getStatus === 'function' ? failure.getStatus() : null,
      },
    };
  }
}

describePgOfferRecorded(
  'top-brand membership PG19 recorded parity (#6463 Part 6)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let server: TestPostgres;
    let pool: Pool;
    let port: PostgresTopBrandMembershipAdapter;

    const replay = pgOfferRecordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/offer-top-brand-membership',
      ),
      {
        pool: () => pool,
        schema,
        tables: [
          { effectKey: 'configRows', table: CONFIGS },
          { effectKey: 'offerRows', table: OFFERS },
        ],
        effects: { warnings: loggerWarnLog() },
      },
    );

    beforeAll(async () => {
      ({ server, pool } = await bootPgOfferSchema(schema));
      port = new PostgresTopBrandMembershipAdapter(pool, schema);
      jest.useFakeTimers({
        now: RECORDED_AT,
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
    }, 60_000);

    afterAll(async () => {
      jest.useRealTimers();
      try {
        const orphans = replay.unreplayed();
        if (orphans.length > 0) {
          throw new Error(`No step replayed ${orphans.join(', ')}`);
        }
      } finally {
        await server?.stop();
      }
    });

    async function reset(seed: Seed, day: number): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}"."${CONFIGS}", "${schema}"."${OFFERS}" RESTART IDENTITY`,
      );
      for (const config of seed.configs ?? []) {
        await insertPgTopBrandConfig(pool, schema, config);
      }
      for (const offer of seed.offers ?? []) {
        await insertPgTopBrandOffer(pool, schema, offer);
      }
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + day * DAY_MS));
    }

    const record = async (
      name: string,
      call: unknown,
      seed: Seed,
      run: () => Promise<unknown>,
    ) => {
      await reset(seed, Number(name.slice(0, 2)));
      await replay(name, call, run);
    };

    const CONFIG_ID = '665f0c0ffee0000000000c01';
    const SECOND_CONFIG_ID = '665f0c0ffee0000000000c02';

    const sync = (offerId: string, enabled: boolean, seed: Seed) => ({
      function: 'syncOfferTopBrandMembership',
      offerId,
      enabled,
      seed,
    });
    const mirror = (memberOfferIds: string[], seed: Seed) => ({
      function: 'mirrorTopBrandExtraStoreFlags',
      memberOfferIds,
      seed,
    });

    it('01 enabling with no stored config creates the document with both device lists', () => {
      const seed: Seed = {};
      return record(
        '01-enable-no-config-creates-the-document',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('02 enabling a second offer appends it to the legacy list and both device lists', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '02-enable-appends-to-both-lists',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('03 enabling an offer already in both device lists sends no write', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A), entry(B)],
            brandsDesktop: [entry(A), entry(B)],
            brandsMobile: [entry(B), entry(A)],
          },
        ],
      };
      return record(
        '03-enable-already-member-writes-nothing',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('04 enabling an offer only the desktop list holds adds it to mobile and rewrites the legacy list from desktop', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A), entry(B)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '04-enable-only-desktop-member-adds-to-mobile',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('05 a legacy document with only brands feeds both device lists', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brands: [entry(A)] }],
      };
      return record(
        '05-enable-legacy-brands-only-document',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('06 a missing mobile list falls back to brands while desktop keeps its own order', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A), entry(C)],
          },
        ],
      };
      return record(
        '06-enable-mobile-list-absent-falls-back-to-brands',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('07 a null device list also falls back to brands', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: null,
            brandsMobile: null,
          },
        ],
      };
      return record(
        '07-enable-null-device-lists-fall-back-to-brands',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('08 refuses to enable when the desktop list holds 30 and writes nothing', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(30),
            brandsDesktop: filler(30),
            brandsMobile: filler(2),
          },
        ],
      };
      return record(
        '08-enable-refused-desktop-full',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('09 refuses to enable when the mobile list holds 30 and desktop has room', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(2),
            brandsDesktop: filler(2),
            brandsMobile: filler(30),
          },
        ],
      };
      return record(
        '09-enable-refused-mobile-full',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('10 accepts the 30th offer when both lists hold 29', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(29),
            brandsDesktop: filler(29),
            brandsMobile: filler(29),
          },
        ],
      };
      return record(
        '10-enable-the-thirtieth-is-accepted',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('11 a full desktop list that already holds the offer still lets mobile take it', () => {
      const desktop = [...filler(29), entry(A)];
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: desktop,
            brandsDesktop: desktop,
            brandsMobile: filler(3),
          },
        ],
      };
      return record(
        '11-enable-desktop-full-but-already-member',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('12 a list stored over the cap reads as the cap, so enabling is refused', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: filler(33),
            brandsDesktop: filler(33),
            brandsMobile: filler(33),
          },
        ],
      };
      return record(
        '12-enable-refused-list-stored-over-the-cap',
        sync(A, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, true)),
      );
    });

    it('13 a blank id does nothing and sends no command', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      return record(
        '13-enable-blank-id-sends-nothing',
        sync('   ', true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, '   ', true)),
      );
    });

    it('14 the id is trimmed before it is stored', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '14-enable-trims-the-id',
        sync(` ${B} `, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, ` ${B} `, true)),
      );
    });

    it('15 enabling rewrites stored entries as plain id and empty cashback, dropping duplicates, blanks and brandId', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [
              { offerId: A, brandId: 'brand-a', cashback: '9%' },
              entry(A),
              { offerId: '  ', cashback: '' },
            ],
            brandsDesktop: [
              { offerId: A, brandId: 'brand-a', cashback: '9%' },
              entry(A),
              { offerId: ` ${C} `, cashback: '3%' },
            ],
            brandsMobile: [{ offerId: C, brandId: 'brand-c', cashback: '' }],
          },
        ],
      };
      return record(
        '15-enable-normalises-the-stored-entries',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('16 with two config documents the read and the write both use the first', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
          {
            id: SECOND_CONFIG_ID,
            market: 'VN',
            brands: [entry(C)],
            brandsDesktop: [entry(C)],
            brandsMobile: [entry(C)],
          },
        ],
      };
      return record(
        '16-enable-two-documents-uses-the-first',
        sync(B, true, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, true)),
      );
    });

    it('17 a failed read throws the store error and writes nothing', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const broken = new PostgresTopBrandMembershipAdapter(
        pool,
        'missing_schema_does_not_exist',
      );
      return record('17-enable-read-fails', sync(B, true, seed), seed, () =>
        outcome(() => syncTopBrandMembership(broken, B, true)),
      );
    });

    it('18 a failed write throws the store error after a successful read', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const spy = jest
        .spyOn(port, 'replaceLists')
        .mockRejectedValueOnce(new Error('pg write failed'));
      return record('18-enable-write-fails', sync(B, true, seed), seed, () =>
        outcome(() => syncTopBrandMembership(port, B, true)).finally(() =>
          spy.mockRestore(),
        ),
      );
    });

    it('19 disabling pulls the offer from the legacy list and both device lists and keeps the others', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A), entry(B), entry(C)],
            brandsDesktop: [entry(C), entry(B), entry(A)],
            brandsMobile: [entry(B)],
          },
        ],
      };
      return record(
        '19-disable-pulls-from-all-three-lists',
        sync(B, false, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, B, false)),
      );
    });

    it('20 disabling an offer no list holds still stamps the document and removes nothing', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record('20-disable-not-a-member', sync(D, false, seed), seed, () =>
        outcome(() => syncTopBrandMembership(port, D, false)),
      );
    });

    it('21 disabling when no config exists writes nothing and creates nothing', () => {
      const seed: Seed = {};
      return record('21-disable-no-config', sync(A, false, seed), seed, () =>
        outcome(() => syncTopBrandMembership(port, A, false)),
      );
    });

    it('22 disabling pulls only the first of two config documents', () => {
      const seed: Seed = {
        configs: [
          {
            id: CONFIG_ID,
            market: 'TH',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
          {
            id: SECOND_CONFIG_ID,
            market: 'VN',
            brands: [entry(A)],
            brandsDesktop: [entry(A)],
            brandsMobile: [entry(A)],
          },
        ],
      };
      return record(
        '22-disable-two-documents-pulls-the-first',
        sync(A, false, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, A, false)),
      );
    });

    it('23 disabling a blank id sends no command', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      return record(
        '23-disable-blank-id-sends-nothing',
        sync('', false, seed),
        seed,
        () => outcome(() => syncTopBrandMembership(port, '', false)),
      );
    });

    it('24 a failed pull throws the store error', () => {
      const seed: Seed = {
        configs: [{ id: CONFIG_ID, market: 'TH', brandsDesktop: [entry(A)] }],
      };
      const spy = jest
        .spyOn(port, 'removeOffer')
        .mockRejectedValueOnce(new Error('pg pull failed'));
      return record('24-disable-write-fails', sync(A, false, seed), seed, () =>
        outcome(() => syncTopBrandMembership(port, A, false)).finally(() =>
          spy.mockRestore(),
        ),
      );
    });

    it('25 mirroring sets the members on, the others off, and leaves a never-flagged offer alone', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
          { id: C, name: 'Offer C', extraStore: true },
          { id: D, name: 'Offer D' },
        ],
      };
      return record(
        '25-mirror-members-on-others-off',
        mirror([A, C], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, [A, C])),
      );
    });

    it('26 mirroring with no members clears every flag in one command', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: true },
          { id: C, name: 'Offer C', extraStore: false },
          { id: D, name: 'Offer D' },
        ],
      };
      return record(
        '26-mirror-no-members-clears-every-flag',
        mirror([], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, [])),
      );
    });

    it('27 mirroring ids that are not valid offer ids counts them as no members', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: false },
        ],
      };
      return record(
        '27-mirror-only-invalid-ids-clears-every-flag',
        mirror(['not-an-id', ''], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, ['not-an-id', ''])),
      );
    });

    it('28 mirroring drops an invalid id beside a valid one', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      return record(
        '28-mirror-drops-an-invalid-id',
        mirror(['not-an-id', A], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, ['not-an-id', A])),
      );
    });

    it('29 mirroring trims the ids and counts a repeated id once', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: false },
          { id: C, name: 'Offer C', extraStore: true },
        ],
      };
      return record(
        '29-mirror-trims-and-dedupes-the-ids',
        mirror([` ${A} `, A, B], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, [` ${A} `, A, B])),
      );
    });

    it('30 mirroring a member that is no offer creates no row', () => {
      const seed: Seed = {
        offers: [{ id: A, name: 'Offer A', extraStore: true }],
      };
      return record(
        '30-mirror-unknown-member-creates-nothing',
        mirror([E], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(port, [E])),
      );
    });

    it('31 a failed first write throws the store error and changes no row', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      const broken = new PostgresTopBrandMembershipAdapter(
        pool,
        'missing_schema_does_not_exist',
      );
      return record(
        '31-mirror-first-write-fails',
        mirror([A], seed),
        seed,
        () => outcome(() => mirrorTopBrandExtraStore(broken, [A])),
      );
    });

    it('32 a failed second write throws the store error and leaves the first applied', () => {
      const seed: Seed = {
        offers: [
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ],
      };
      return record(
        '32-mirror-second-write-fails',
        mirror([A], seed),
        seed,
        () =>
          withRefusedPgWrites(
            pool,
            schema,
            OFFERS,
            'NEW.extra_store IS FALSE',
            () => outcome(() => mirrorTopBrandExtraStore(port, [A])),
          ),
      );
    });
  },
);
