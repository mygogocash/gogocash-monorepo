import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
} from 'src/affiliate/testing/networks-recorded.postgres';
import { type BrandCountriesPort } from './brand-countries.port';
import { PostgresBrandCountriesAdapter } from './brand-countries.postgres.adapter';
import {
  countryRegistryFromRows,
  runBrandCountriesBackfill,
  type BrandCountriesBackfillDeps,
} from './brand-countries-backfill';
import {
  readAllBrandRowsPg,
  seedBrandRowPg,
  seedProgramRowPg,
} from './testing/brand-postgres-seed';

const DIR = join(
  __dirname,
  '../test-support/recorded/brand-countries-backfill',
);

type RecordedFile = {
  call: { apply: boolean; pageSize: number };
  output: Record<string, unknown>;
};

const readRecorded = (name: string): RecordedFile =>
  JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as RecordedFile;

describeWhenPg('BrandCountriesBackfill recorded PG parity', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let port: BrandCountriesPort;
  let txAdapter: DirectPgTransactionAdapter;

  const SCHEMA = 'public';
  const RUN = {
    id: 'run-2026-11-15',
    at: new Date('2026-11-15T05:00:00.000Z'),
  };

  const SCOPED_ID = new Types.ObjectId('646400000000000000000001');
  const WORLDWIDE_PROG_ID = new Types.ObjectId('646400000000000000000002');
  const EMPTY_ID = new Types.ObjectId('646400000000000000000003');
  const ALREADY_ID = new Types.ObjectId('646400000000000000000004');

  beforeAll(async () => {
    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
    port = new PostgresBrandCountriesAdapter(pool, { schema: SCHEMA });
    txAdapter = new DirectPgTransactionAdapter(pool);
  });

  afterAll(async () => {
    try {
      assertReplayedAll(DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  beforeEach(async () => {
    await db.execute(
      pgSql`TRUNCATE ${pgTable('brands', SCHEMA)}, ${pgTable('offers', SCHEMA)}, ${pgTable('admin_activity_events', SCHEMA)}`,
    );
    await seedBrandRowPg(db, SCHEMA, {
      _id: SCOPED_ID,
      brand_name: 'Scoped',
      default_country: 'th',
    });
    await seedBrandRowPg(db, SCHEMA, {
      _id: WORLDWIDE_PROG_ID,
      brand_name: 'Worldwide program',
      is_global: false,
    });
    await seedBrandRowPg(db, SCHEMA, {
      _id: EMPTY_ID,
      brand_name: 'No country',
      default_country: 'ZZ',
    });
    await seedBrandRowPg(db, SCHEMA, {
      _id: ALREADY_ID,
      brand_name: 'Already set',
      countries: ['SG'],
    });
    await seedProgramRowPg(db, SCHEMA, {
      brand_id: SCOPED_ID,
      source: 'involve',
      offer_id: 1,
      countries_iso: ['MY', 'ZZ'],
    });
    await seedProgramRowPg(db, SCHEMA, {
      brand_id: SCOPED_ID,
      source: 'involve',
      offer_id: 3,
      countries: 'VN, MY',
    });
    await seedProgramRowPg(db, SCHEMA, {
      brand_id: WORLDWIDE_PROG_ID,
      source: 'involve',
      offer_id: 2,
      is_global: true,
    });
  });

  function makeDeps(opts?: {
    onFillRivalId?: Types.ObjectId;
    throwAfterSecondWrite?: boolean;
  }): BrandCountriesBackfillDeps {
    let writeCount = 0;
    const wrappedPort: BrandCountriesPort = Object.assign(
      Object.create(Object.getPrototypeOf(port)) as BrandCountriesPort,
      port,
      {
        pageBrandsWithoutCountries: (
          after: Types.ObjectId | undefined,
          limit: number,
        ) => port.pageBrandsWithoutCountries(after, limit),
        listProgramMarketsOfBrands: (brandIds: Types.ObjectId[]) =>
          port.listProgramMarketsOfBrands(brandIds),
        fillCountriesIfAbsent: async (
          brandId: Types.ObjectId,
          countries: string[],
          tx: TransactionToken,
        ) => {
          if (
            opts?.onFillRivalId &&
            String(brandId) === String(opts.onFillRivalId)
          ) {
            // Simulate a rival admin update committing before our guarded write
            await db.execute(
              pgSql`UPDATE ${pgTable('brands', SCHEMA)} SET countries = ${['SG']}::text[], countries_kind = 'array', countries_raw = ${JSON.stringify(['SG'])}::jsonb WHERE id = ${brandId.toHexString()}`,
            );
          }
          const outcome = await port.fillCountriesIfAbsent(
            brandId,
            countries,
            tx,
          );
          writeCount += 1;
          if (opts?.throwAfterSecondWrite && writeCount === 2) {
            throw new Error('recorded failure after the second brand write');
          }
          return outcome;
        },
      },
    );

    const eventsTable = pgTable('admin_activity_events', SCHEMA);
    return {
      port: wrappedPort,
      activity: {
        insertOne: async (doc, options) => {
          const exec = options?.session
            ? pgDirectExecutorOf(options.session as TransactionToken)
            : db;
          const id = new Types.ObjectId().toHexString();
          await exec.execute(pgSql`
            INSERT INTO ${eventsTable} (
              id, occurred_at, actor_type, actor_id, actor_label,
              action, entity_type, entity_id, summary, metadata
            )
            VALUES (
              ${id},
              ${(doc.occurred_at as Date).toISOString()}::timestamptz,
              ${String(doc.actor_type)},
              ${String(doc.actor_id)},
              ${String(doc.actor_label)},
              ${String(doc.action)},
              ${String(doc.entity_type)},
              ${String(doc.entity_id)},
              ${String(doc.summary)},
              ${JSON.stringify(doc.metadata ?? {})}::jsonb
            )
          `);
        },
      },
      runInTransaction: (work) => txAdapter.run((tx) => work(tx)),
      registry: countryRegistryFromRows([]),
      run: RUN,
    };
  }

  async function readEvents() {
    return db.query<{ entity_id: string; action: string }>(
      pgSql`SELECT entity_id, action FROM ${pgTable('admin_activity_events', SCHEMA)} ORDER BY entity_id ASC`,
    );
  }

  it('01 dry-run pages without writing', async () => {
    const name = '01-dry-run-pages-without-writing';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    const report = await runBrandCountriesBackfill(makeDeps(), rec.call);
    expect(encodeJson(report)).toEqual(rec.output);
    expect(await readEvents()).toEqual([]);
  });

  it('02 apply writes one event per changed brand', async () => {
    const name = '02-apply-writes-one-event-per-changed-brand';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    const report = await runBrandCountriesBackfill(makeDeps(), rec.call);
    expect(encodeJson(report)).toEqual(rec.output);
    expect(await readEvents()).toEqual([
      { entity_id: SCOPED_ID.toHexString(), action: 'brand.countries.updated' },
      {
        entity_id: WORLDWIDE_PROG_ID.toHexString(),
        action: 'brand.countries.updated',
      },
    ]);
    const brands = await readAllBrandRowsPg(db, SCHEMA);
    expect(
      brands.find((b) => String(b._id) === SCOPED_ID.toHexString())?.countries,
    ).toEqual(['TH', 'MY', 'VN']);
    expect(
      brands.find((b) => String(b._id) === WORLDWIDE_PROG_ID.toHexString())
        ?.countries,
    ).toEqual([]);
  });

  it('03 rerun leaves existing lists alone', async () => {
    const name = '03-rerun-leaves-existing-lists-alone';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await runBrandCountriesBackfill(makeDeps(), { apply: true, pageSize: 2 });
    await db.execute(
      pgSql`TRUNCATE ${pgTable('admin_activity_events', SCHEMA)}`,
    );
    const rerun = await runBrandCountriesBackfill(makeDeps(), rec.call);
    expect(encodeJson(rerun)).toEqual(rec.output);
    expect(await readEvents()).toEqual([]);
  });

  it('04 rival list wins and its losing event rolls back', async () => {
    const name = '04-rival-list-wins-and-its-losing-event-rolls-back';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    const report = await runBrandCountriesBackfill(
      makeDeps({ onFillRivalId: WORLDWIDE_PROG_ID }),
      rec.call,
    );
    expect(encodeJson(report)).toEqual(rec.output);
    expect(await readEvents()).toEqual([
      { entity_id: SCOPED_ID.toHexString(), action: 'brand.countries.updated' },
    ]);
    const brands = await readAllBrandRowsPg(db, SCHEMA);
    expect(
      brands.find((b) => String(b._id) === WORLDWIDE_PROG_ID.toHexString())
        ?.countries,
    ).toEqual(['SG']);
  });

  it('05 failure after write rolls back only its own brand', async () => {
    const name = '05-failure-after-write-rolls-back-only-its-own-brand';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await expect(
      runBrandCountriesBackfill(
        makeDeps({ throwAfterSecondWrite: true }),
        rec.call,
      ),
    ).rejects.toThrow(String(rec.output.error));
    expect(await readEvents()).toEqual([
      { entity_id: SCOPED_ID.toHexString(), action: 'brand.countries.updated' },
    ]);
    const brands = await readAllBrandRowsPg(db, SCHEMA);
    expect(
      brands.find((b) => String(b._id) === SCOPED_ID.toHexString())?.countries,
    ).toEqual(['TH', 'MY', 'VN']);
    expect(
      brands.find((b) => String(b._id) === WORLDWIDE_PROG_ID.toHexString())
        ?.countries,
    ).toBeUndefined();
  });
});
