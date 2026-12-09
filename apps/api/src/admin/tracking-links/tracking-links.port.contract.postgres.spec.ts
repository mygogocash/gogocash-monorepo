import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeTrackingLinksPortContract,
  type TrackingLinksContractHarness,
} from './tracking-links.port.contract';
import { PostgresTrackingLinksAdapter } from './tracking-links.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[tracking-links postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

function hexOf(id: unknown): string {
  return id instanceof Types.ObjectId
    ? id.toHexString()
    : String(id).toLowerCase();
}

async function insertMember(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = hexOf(row._id);
  await pool.query(
    `INSERT INTO "${schema}"."users" (
      id, id_firebase, email, username, mobile, market
    ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      `fb-${id}`,
      'email' in row ? (row.email as string | null) : null,
      'username' in row ? (row.username as string | null) : null,
      'mobile' in row ? (row.mobile as string | null) : null,
      'market' in row ? (row.market as string | null) : null,
    ],
  );
}

async function insertOffer(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = hexOf(row._id);
  await pool.query(
    `INSERT INTO "${schema}"."offers" (
      id, offer_id, offer_name, source, countries_iso, disabled
    ) VALUES ($1, $2::bigint, $3, $4, $5::jsonb, $6)`,
    [
      id,
      row.offer_id !== undefined && row.offer_id !== null
        ? String(row.offer_id)
        : null,
      row.offer_name !== undefined ? (row.offer_name as string | null) : null,
      row.source !== undefined ? (row.source as string | null) : null,
      row.countries_iso !== undefined
        ? JSON.stringify(row.countries_iso)
        : null,
      row.disabled !== undefined ? (row.disabled as boolean | null) : null,
    ],
  );
}

async function insertLink(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = hexOf(row._id);
  let userId: string | null = null;
  let userIdKind: string | null = null;
  if ('user_id' in row && row.user_id !== undefined) {
    if (row.user_id === null) {
      userIdKind = 'null';
    } else if (row.user_id instanceof Types.ObjectId) {
      userId = row.user_id.toHexString();
      userIdKind = 'objectid';
    } else {
      userId = String(row.user_id).toLowerCase();
      userIdKind = 'string';
    }
  }

  let offerId: string | null = null;
  let offerIdKind: string | null = null;
  if ('offer_id' in row && row.offer_id !== undefined) {
    if (row.offer_id === null) {
      offerIdKind = 'null';
    } else if (typeof row.offer_id === 'number') {
      offerId = String(row.offer_id);
      offerIdKind = 'number';
    }
  }

  let source: string | null = null;
  let sourceKind: string | null = null;
  if ('source' in row && row.source !== undefined) {
    if (row.source === null) {
      sourceKind = 'null';
    } else {
      source = String(row.source);
      sourceKind = 'string';
    }
  }

  let clickDate: string[] | null = null;
  let clickDateKind: string | null = null;
  if ('click_date' in row && row.click_date !== undefined) {
    if (row.click_date === null) {
      clickDateKind = 'null';
    } else if (Array.isArray(row.click_date)) {
      clickDate = row.click_date.map((d) =>
        d instanceof Date ? d.toISOString() : String(d),
      );
      clickDateKind = 'array';
    }
  }

  await pool.query(
    `INSERT INTO "${schema}"."deeplinks" (
      id, user_id, user_id_kind, merchant_id,
      offer_id, offer_id_kind, deeplink,
      click_date, click_date_kind,
      source, source_kind,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4::bigint,
      $5::bigint, $6, $7,
      $8::timestamptz[], $9,
      $10, $11,
      $12::timestamptz, $13::timestamptz
    )`,
    [
      id,
      userId,
      userIdKind,
      row.merchant_id !== undefined && row.merchant_id !== null
        ? String(row.merchant_id)
        : null,
      offerId,
      offerIdKind,
      row.deeplink !== undefined ? (row.deeplink as string | null) : null,
      clickDate,
      clickDateKind,
      source,
      sourceKind,
      row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
    ],
  );
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('TrackingLinksPort on real PostgreSQL', () => {
  let pg: TestPostgres;
  let pool: Pool;
  let nyPool: Pool;
  let schema: string;
  let nySchema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(4);
    schema = await pg.createSchema('main');
    nySchema = await pg.createSchema('ny');
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, nySchema);

    brokenSchema = await pg.createSchema('broken');
    for (const tbl of ['deeplinks', 'users', 'offers']) {
      await pool.query(
        `CREATE VIEW "${brokenSchema}"."${tbl}" AS SELECT * FROM "${schema}"."${tbl}" WHERE 1 / 0 = 0`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    await nyPool?.end();
    await pool?.end();
    await pg?.stop();
  });

  function makeHarness(
    activePool: () => Pool,
    activeSchema: () => string,
  ): TrackingLinksContractHarness {
    return {
      port: () =>
        new PostgresTrackingLinksAdapter(activePool(), activeSchema()),
      brokenPort: () =>
        new PostgresTrackingLinksAdapter(activePool(), brokenSchema),
      isStoreDownError: (error) => error instanceof Error,
      idOf: (hex: string) => new Types.ObjectId(hex),
      async reset() {
        await activePool().query(
          `TRUNCATE TABLE "${activeSchema()}"."deeplinks", "${activeSchema()}"."offers", "${activeSchema()}"."users" CASCADE`,
        );
      },
      async insert({ links = [], members = [], offers = [] }) {
        for (const member of members) {
          await insertMember(activePool(), activeSchema(), member);
        }
        for (const offer of offers) {
          await insertOffer(activePool(), activeSchema(), offer);
        }
        for (const link of links) {
          await insertLink(activePool(), activeSchema(), link);
        }
      },
    };
  }

  describeTrackingLinksPortContract('PostgresTrackingLinksAdapter (UTC)', () =>
    makeHarness(
      () => pool,
      () => schema,
    ),
  );

  describeZones('with America/New_York TimeZone', () => {
    beforeAll(async () => {
      await pool.query(
        `ALTER DATABASE postgres SET TimeZone = 'America/New_York'`,
      );
      nyPool = pg.newPool(4);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeTrackingLinksPortContract(
      'PostgresTrackingLinksAdapter (America/New_York)',
      () =>
        makeHarness(
          () => nyPool,
          () => nySchema,
        ),
    );
  });
});
