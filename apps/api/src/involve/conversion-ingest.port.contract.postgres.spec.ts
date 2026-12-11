import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { MergedAccountUnresolvedError } from 'src/user/merged-account';
import {
  describeConversionIngestPortContract,
  type ConversionIngestContractHarness,
} from './conversion-ingest.port.contract';
import {
  PostgresConversionIngestAdapter,
  readPgConversionRows,
  readPgWalletAdjustmentRows,
  storePgActivationRows,
  storePgConversionRows,
  storePgFeeStructureRows,
  storePgLinkRows,
  storePgMemberRows,
  storePgOfferRows,
  storePgTermsVersionRows,
  storePgWalletAdjustmentRows,
} from './conversion-ingest.postgres.adapter';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[conversion-ingest postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const ALL_TABLES = [
  'offers',
  'deeplinks',
  'conversions',
  'gogosense_activation_events',
  'wallet_adjustments',
  'fee_rates',
  'brand_terms_versions',
  'users',
] as const;

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  const stmts = ALL_TABLES.map(
    (tbl) => `
      CREATE VIEW "${brokenSchema}"."${tbl}" AS
      SELECT * FROM "${schema}"."${tbl}" WHERE (SELECT 1 / 0) = 1
      UNION ALL
      SELECT * FROM "${schema}"."${tbl}" WHERE false;
    `,
  );
  await pool.query(stmts.join('\n'));
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection & Pick<Pool, 'connect'> {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

describePostgres(
  'PostgresConversionIngestAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let schemaPool: PgConnection & Pick<Pool, 'connect'>;
    let brokenPool: PgConnection & Pick<Pool, 'connect'>;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('convingest');
      brokenSchema = await server.createSchema('convingestbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, schema, brokenSchema);
      schemaPool = makeSchemaPool(pool, schema);
      brokenPool = makeSchemaPool(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      txFactory: (
        conn: PgConnection & Pick<Pool, 'connect'>,
      ) => TransactionPort,
      getConn: () => PgConnection & Pick<Pool, 'connect'> = () => schemaPool,
    ): ConversionIngestContractHarness => {
      const seqCounter = { current: -2_000_000_000_000n };
      return {
        port: () => new PostgresConversionIngestAdapter(getConn(), schema),
        reset: async () => {
          seqCounter.current = -2_000_000_000_000n;
          const rels = ALL_TABLES.map((t) => `"${schema}"."${t}"`).join(', ');
          await pool.query(`TRUNCATE ${rels} CASCADE`);
        },
        storeOffers: (rows) =>
          storePgOfferRows(toPgExecutor(pool), schema, rows),
        storeLinks: (rows) => storePgLinkRows(toPgExecutor(pool), schema, rows),
        storeConversions: (rows) =>
          storePgConversionRows(toPgExecutor(pool), schema, rows, seqCounter),
        storedConversions: () =>
          readPgConversionRows(toPgExecutor(pool), schema),
        storeActivations: (rows) =>
          storePgActivationRows(toPgExecutor(pool), schema, rows),
        storeCompensations: (rows) =>
          storePgWalletAdjustmentRows(toPgExecutor(pool), schema, rows),
        storedAdjustments: () =>
          readPgWalletAdjustmentRows(toPgExecutor(pool), schema),
        storeMembers: (rows) =>
          storePgMemberRows(toPgExecutor(pool), schema, rows),
        storeFeeStructures: (rows) =>
          storePgFeeStructureRows(toPgExecutor(pool), schema, rows),
        storeTermsVersions: (rows) =>
          storePgTermsVersionRows(toPgExecutor(pool), schema, rows),
        brokenPort: () =>
          new PostgresConversionIngestAdapter(brokenPool, brokenSchema),
        portWithFailingTermsHistory: () =>
          new PostgresConversionIngestAdapter(
            getConn(),
            schema,
            brokenPool,
            brokenSchema,
          ),
        transactions: () => txFactory(getConn()),
        callerTransaction: (fn) => txFactory(getConn()).run(fn),
        idleSession: (fn) => fn(null as never),
        expectStoreFailure: (caught) => {
          expect(caught).toBeInstanceOf(Error);
          const code = (caught as { code?: unknown }).code;
          expect(['22012', '55000', '0A000']).toContain(code);
        },
        capabilities: {
          supportsDuplicateOfferSourceKey: false,
          supportsDuplicateConversionId: false,
        },
      };
    };

    describeConversionIngestPortContract(
      'PostgresConversionIngestAdapter (PostgresTransactionAdapter, PostgreSQL 19)',
      () =>
        makeHarness((conn) => new PostgresTransactionAdapter(conn as never)),
    );

    describeConversionIngestPortContract(
      'PostgresConversionIngestAdapter (DirectPgTransactionAdapter, PostgreSQL 19)',
      () => makeHarness((conn) => new DirectPgTransactionAdapter(conn)),
    );

    describeZones(`when session TimeZone is ${ZONE}`, () => {
      describeConversionIngestPortContract(
        `PostgresConversionIngestAdapter (${ZONE})`,
        () =>
          makeHarness(
            (conn) => new PostgresTransactionAdapter(conn as never),
            () => makeSchemaPool(pool, schema, ZONE),
          ),
      );
    });

    describe('PostgreSQL compat-marker guards (#578)', () => {
      it('respects offer_id_kind / provider_*_id_kind / source_kind in catalogue reads and users.stored_null_keys in applyPartnerReversal', async () => {
        const harness = makeHarness(
          (conn) => new PostgresTransactionAdapter(conn as never),
        );
        await harness.reset();
        const port = harness.port();

        const BAD_OFFER_ID = '6466b0000000000000000101';
        const SOURCE_NULL_OFFER_ID = '6466b0000000000000000102';
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, offer_id_kind, offer_id_raw,
            merchant_id, provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
            source, source_kind
          ) VALUES (
            $1, 10, 'raw', '{"raw":"10"}'::jsonb,
            99, 501, 'raw', '{"raw":"501"}'::jsonb,
            'involve', 'string'
          ), (
            $2, 11, 'number', NULL,
            88, 502, 'number', NULL,
            NULL, 'null'
          )
          `,
          [BAD_OFFER_ID, SOURCE_NULL_OFFER_ID],
        );

        await expect(port.involveOfferMerchant(10)).resolves.toBeNull();
        await expect(
          port.relinkedInvolveOfferMerchant(501),
        ).resolves.toBeNull();
        await expect(port.legacyOfferMerchant(11)).resolves.toBeNull();
        await expect(
          port.relinkedInvolveCatalogueIdentity(502),
        ).resolves.toEqual({
          offer_id: 11,
          merchant_id: 88,
        });

        const MERGE_USER_ID = '6466b0000000000000000201';
        const KEPT_USER_ID = '6466b0000000000000000202';
        const CONV_OBJ_ID = '6466b0000000000000000203';
        await pool.query(
          `
          INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id, stored_null_keys)
          VALUES ($1, $1, $2, ARRAY['merged_into_user_id']::text[]),
                 ($2, $2, NULL, NULL)
          `,
          [MERGE_USER_ID, KEPT_USER_ID],
        );
        await pool.query(
          `
          INSERT INTO "${schema}".offers (id, offer_id, source, max_cap, upsize_max_cap, upsize_max_cap_is_null, stored_null_keys)
          VALUES ('6466b0000000000000000204', 42, 'involve', 100, NULL, TRUE, ARRAY['upsize_special_commission']::text[])
          `,
        );
        await harness.storeFeeStructures([{ system: 0 }]);
        const orderRow = {
          _id: new Types.ObjectId(CONV_OBJ_ID),
          conversion_id: 8801,
          offer_id: 42,
          offer_name: 'Shop',
          merchant_id: 1,
          source: 'involve',
          user_id: new Types.ObjectId(MERGE_USER_ID),
          conversion_status: 'approved',
          currency: 'THB',
          sale_amount: 500,
          payout: 50,
          datetime_conversion: new Date('2026-11-01T00:00:00.000Z'),
        };
        await harness.storeConversions([orderRow as never]);

        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        const verdict = await port.applyPartnerReversal(
          {
            conversion_id: 8801,
            offer_id: 42,
            merchant_id: 1,
            offer_name: 'Shop',
            source: 'involve',
            user_id: new Types.ObjectId(MERGE_USER_ID),
            conversion_status: 'rejected',
            rejection_reason_type: 'cancelled_or_returned',
            currency: 'THB',
            sale_amount: 500,
            payout: 50,
            datetime_conversion: new Date('2026-11-01T00:00:00.000Z'),
          } as never,
          { adapter: 'postback', authoritative: false },
        );
        expect(verdict.outcome).toBe('take_back_recorded');
        const lines = await harness.storedAdjustments();
        expect(lines).toHaveLength(1);
        expect(String(lines[0]!.user_id)).toBe(MERGE_USER_ID);

        // #622: users.merged_into_user_id_raw stores & reads raw JSONB directly without { value } wrapping.
        const BAD_MERGE_USER_ID = '6466b0000000000000000211';
        const BAD_EMPTY_USER_ID = '6466b0000000000000000212';
        await pool.query(
          `
          INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id, merged_into_user_id_raw)
          VALUES ($1, $1, NULL, '"not-an-id"'::jsonb)
          `,
          [BAD_MERGE_USER_ID],
        );
        await storePgMemberRows(toPgExecutor(pool), schema, [
          {
            _id: new Types.ObjectId(BAD_EMPTY_USER_ID),
            id_firebase: BAD_EMPTY_USER_ID,
            merged_into_user_id: '',
          },
        ]);
        const storedEmpty = await pool.query<{ raw: unknown }>(
          `SELECT merged_into_user_id_raw AS raw FROM "${schema}".users WHERE id = $1`,
          [BAD_EMPTY_USER_ID],
        );
        expect(storedEmpty.rows[0]?.raw).toBe('');

        await harness.storeConversions([
          {
            _id: new Types.ObjectId('6466b0000000000000000213'),
            conversion_id: 8802,
            offer_id: 42,
            offer_name: 'Shop',
            merchant_id: 1,
            source: 'involve',
            user_id: new Types.ObjectId(BAD_MERGE_USER_ID),
            conversion_status: 'approved',
            currency: 'THB',
            sale_amount: 500,
            payout: 50,
            datetime_conversion: new Date('2026-11-01T00:00:00.000Z'),
          } as never,
        ]);
        await expect(
          port.applyPartnerReversal(
            {
              conversion_id: 8802,
              offer_id: 42,
              merchant_id: 1,
              offer_name: 'Shop',
              source: 'involve',
              user_id: new Types.ObjectId(BAD_MERGE_USER_ID),
              conversion_status: 'rejected',
              rejection_reason_type: 'cancelled_or_returned',
              currency: 'THB',
              sale_amount: 500,
              payout: 50,
              datetime_conversion: new Date('2026-11-01T00:00:00.000Z'),
            } as never,
            { adapter: 'postback', authoritative: false },
          ),
        ).rejects.toThrow(MergedAccountUnresolvedError);
      });
    });
  },
);
