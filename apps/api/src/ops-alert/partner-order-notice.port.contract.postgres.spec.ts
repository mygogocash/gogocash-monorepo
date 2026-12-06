import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import { PostgresPartnerOrderNoticeAdapter } from './partner-order-notice.postgres.adapter';
import type { PartnerNoticeInsert } from './partner-order-notice.port';
import { describePartnerOrderNoticePortContract } from './partner-order-notice.port.contract';

/**
 * #6416 Part 1b: the partner-order-notice port on a PostgreSQL 19, running
 * the same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips, as the
 * real-MongoDB specs do without a server. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file instead of skipping.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner-order-notice postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'partner_order_notices';
const ZONE = 'Asia/Bangkok';
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Fixed fixtures sit in November 2026. The 365-day window is measured from
 * this instant, so the specs hold on any day they run.
 */
const FROZEN_NOW = new Date('2026-11-16T00:00:00.000Z');

/** Only Date is faked: the driver's timers run as usual. See freezeDate. */
function freezeNoticeClock(): void {
  jest.useFakeTimers({
    now: FROZEN_NOW,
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
}

/**
 * The zone cases change the throwaway server's database TimeZone. A named
 * server is never altered, so they run on the local server only.
 * `process.env.TZ` is not set here: assigning it inside a Jest file does not
 * change the process zone. The Bangkok and UTC runs set `TZ` on the command.
 */
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const UTC_TEXT = `to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function bindTime(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  throw new Error('a notice time is a Date');
}

function storedRows(pool: Pool, schema: string) {
  return async (): Promise<Array<Record<string, unknown>>> => {
    const result = await pool.query(
      `SELECT ${UTC_TEXT} AS received_at, partner, outcome, reason,
              conversion_id, offer_id::text AS offer_id, conversion_status
       FROM "${schema}".${TABLE}
       ORDER BY id`,
    );
    return result.rows.map((row: Record<string, unknown>) => {
      const stored: Record<string, unknown> = {
        received_at: new Date(String(row.received_at)),
        partner: row.partner,
        outcome: row.outcome,
        reason: row.reason,
      };
      if (row.conversion_id !== null) stored.conversion_id = row.conversion_id;
      if (row.offer_id !== null) stored.offer_id = Number(row.offer_id);
      if (row.conversion_status !== null) {
        stored.conversion_status = row.conversion_status;
      }
      return stored;
    });
  };
}

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresPartnerOrderNoticeAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: storedRows(pool, schema),
    store: async (row: Record<string, unknown>) => {
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (received_at, partner, outcome, reason, conversion_id, offer_id,
            conversion_status)
         VALUES ($1::timestamptz, $2, $3, $4, $5, $6, $7)`,
        [
          bindTime(row.received_at),
          row.partner,
          row.outcome,
          row.reason,
          row.conversion_id ?? null,
          row.offer_id ?? null,
          row.conversion_status ?? null,
        ],
      );
    },
    brokenPort: () =>
      new PostgresPartnerOrderNoticeAdapter(prisma, brokenSchema),
  };
}

describePostgres(
  'PostgresPartnerOrderNoticeAdapter on PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: SpecPrismaClient;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0012_partner_order_notices.sql', schema);
      // A view every read of which fails (division by zero on each column
      // the adapter selects, so the planner cannot drop the failure) and
      // which takes no write. Each method is one statement.
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT (1 / 0) AS id,
           now() + (1 / 0) * interval '1 second' AS received_at,
           ('' || (1 / 0)::text) AS partner,
           ('' || (1 / 0)::text) AS outcome,
           ('' || (1 / 0)::text) AS reason,
           ('' || (1 / 0)::text) AS conversion_id,
           (1 / 0) AS offer_id,
           ('' || (1 / 0)::text) AS conversion_status`,
      );
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    beforeEach(() => {
      freezeNoticeClock();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    describePartnerOrderNoticePortContract('PostgreSQL', () =>
      harness(prisma, pool, schema, brokenSchema),
    );

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as SpecPrismaClient;
      expect(
        () => new PostgresPartnerOrderNoticeAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
    });

    it('keeps the partner-time index and the received_at index', async () => {
      const result = await pool.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2
         ORDER BY indexname`,
        [schema, TABLE],
      );
      const names = result.rows.map(
        (row: { indexname: string }) => row.indexname,
      );
      expect(names).toEqual(
        expect.arrayContaining([
          'idx_partner_order_notices_partner_received_at',
          'idx_partner_order_notices_received_at',
        ]),
      );
      const byName = new Map(
        result.rows.map((row: { indexname: string; indexdef: string }) => [
          row.indexname,
          row.indexdef,
        ]),
      );
      expect(
        byName.get('idx_partner_order_notices_partner_received_at'),
      ).toContain('(partner, received_at DESC)');
      expect(byName.get('idx_partner_order_notices_received_at')).toContain(
        '(received_at)',
      );
    });

    describe('missing-field and scope-widening', () => {
      const port = () => new PostgresPartnerOrderNoticeAdapter(prisma, schema);
      const readStored = () => storedRows(pool, schema)();
      const decoy: Record<string, unknown> = {
        received_at: new Date('2026-11-01T00:00:00.000Z'),
        partner: 'optimise',
        outcome: 'held',
        reason: 'pending',
        conversion_id: 'DECOY',
      };

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
        await harness(prisma, pool, schema, brokenSchema).store(decoy);
      });

      // Every required column is NOT NULL and, for a string, not blank. The
      // omission is refused, the decoy stays, and the partner stays unread.
      it.each(['received_at', 'partner', 'outcome', 'reason'])(
        'refuses a row that lacks %s, and the decoy stays',
        async (column) => {
          const columns = [
            'received_at',
            'partner',
            'outcome',
            'reason',
            'conversion_id',
            'offer_id',
            'conversion_status',
          ];
          const values: Record<string, string> = {
            received_at: `'2026-11-10T12:00:00.000Z'::timestamptz`,
            partner: `'involve'`,
            outcome: `'saved'`,
            reason: `'pending'`,
            conversion_id: `'9001'`,
            offer_id: `10`,
            conversion_status: `'pending'`,
          };
          const kept = columns.filter((name) => name !== column);
          const error = await pool
            .query(
              `INSERT INTO "${schema}".${TABLE} (${kept.join(', ')})
               VALUES (${kept.map((name) => values[name]).join(', ')})`,
            )
            .then(
              () => undefined,
              (caught: unknown) => caught,
            );
          expect(sqlStateOf(error)).toBe('23502');
          expect(await readStored()).toEqual([
            expect.objectContaining({
              partner: 'optimise',
              conversion_id: 'DECOY',
            }),
          ]);
          await expect(port().latestReceivedAt('involve')).resolves.toBeNull();
        },
      );

      it('stores a notice and leaves every decoy row as it was', async () => {
        const notice: PartnerNoticeInsert = {
          received_at: new Date('2026-11-10T12:00:00.000Z'),
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
          conversion_id: '9001',
          offer_id: 10,
          conversion_status: 'pending',
        };
        await port().insert(notice);
        expect(await readStored()).toEqual([
          expect.objectContaining({
            partner: 'optimise',
            outcome: 'held',
            conversion_id: 'DECOY',
            received_at: decoy.received_at,
          }),
          expect.objectContaining(notice),
        ]);
      });

      it('latestReceivedAt(involve) is the involve notice, not the longer partner stored first', async () => {
        const longer = new Date('2026-11-12T00:00:00.000Z');
        const exact = new Date('2026-11-10T12:00:00.000Z');
        await port().insert({
          received_at: longer,
          partner: 'involveX',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: exact,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await expect(port().latestReceivedAt('involve')).resolves.toEqual(
          exact,
        );
        await expect(port().latestReceivedAt('involveX')).resolves.toEqual(
          longer,
        );
        await expect(port().latestReceivedAt('INVOLVE')).resolves.toBeNull();
      });

      it('outcome counts for involve stay 2 when optimise ties that outcome', async () => {
        const from = new Date('2026-11-10T00:00:00.000Z');
        const to = new Date('2026-11-11T00:00:00.000Z');
        const at = new Date('2026-11-10T12:00:00.000Z');
        await port().insert({
          received_at: at,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: new Date('2026-11-10T13:00:00.000Z'),
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: at,
          partner: 'optimise',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: new Date('2026-11-10T14:00:00.000Z'),
          partner: 'optimise',
          outcome: 'saved',
          reason: 'pending',
        });
        await expect(
          port().outcomeCounts('involve', from, to),
        ).resolves.toEqual([{ _id: 'saved', count: 2 }]);
        await expect(
          port().outcomeCounts('optimise', from, to),
        ).resolves.toEqual([{ _id: 'saved', count: 2 }]);
        expect(await readStored()).toHaveLength(5);
      });

      it('counts a notice at from and not a notice at to', async () => {
        const from = new Date('2026-11-10T00:00:00.000Z');
        const to = new Date('2026-11-11T00:00:00.000Z');
        await port().insert({
          received_at: from,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: new Date('2026-11-09T23:00:00.000Z'),
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: to,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await expect(
          port().outcomeCounts('involve', from, to),
        ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
        expect(await readStored()).toHaveLength(4);
      });

      it('awaiting-pull keeps involve when optimise logged the same order', async () => {
        const from = new Date('2026-11-10T00:00:00.000Z');
        const to = new Date('2026-11-11T00:00:00.000Z');
        const earlier = new Date('2026-11-10T08:00:00.000Z');
        const later = new Date('2026-11-10T18:00:00.000Z');
        await port().insert({
          received_at: earlier,
          partner: 'involve',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await port().insert({
          received_at: later,
          partner: 'involve',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await port().insert({
          received_at: later,
          partner: 'optimise',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await port().insert({
          received_at: earlier,
          partner: 'involve',
          outcome: 'dropped',
          reason: 'unmatched_attribution',
          conversion_id: '9101',
        });
        await port().insert({
          received_at: earlier,
          partner: 'INVOLVE',
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        });
        await expect(
          port().awaitingPullGroups('involve', from, to),
        ).resolves.toEqual([{ _id: '9101', count: 2, latest_at: later }]);
        expect(await readStored()).toHaveLength(6);
      });

      it('counts a notice 364 days old and ignores one 366 days old', async () => {
        const now = Date.now();
        const at364 = new Date(now - 364 * DAY_MS);
        // One minute newer than exactly 366 days, so it is still outside 365
        // days and inside a 366-day window.
        const at366 = new Date(now - 366 * DAY_MS + 60_000);
        const from = new Date(now - 400 * DAY_MS);
        const to = new Date(now + DAY_MS);
        await port().insert({
          received_at: at364,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: at366,
          partner: 'involve',
          outcome: 'saved',
          reason: 'pending',
        });
        await port().insert({
          received_at: at366,
          partner: 'only-old',
          outcome: 'saved',
          reason: 'pending',
        });
        expect(await readStored()).toHaveLength(4);
        await expect(
          port().outcomeCounts('involve', from, to),
        ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
        await expect(port().latestReceivedAt('involve')).resolves.toEqual(
          at364,
        );
        await expect(port().latestReceivedAt('only-old')).resolves.toBeNull();
        await expect(
          port().awaitingPullGroups('involve', from, to),
        ).resolves.toEqual([]);
      });

      it('awaiting-pull: the from edge is counted, the to edge, a longer partner and another outcome are not', async () => {
        const from = new Date('2026-11-10T00:00:00.000Z');
        const to = new Date('2026-11-11T00:00:00.000Z');
        const noon = new Date('2026-11-10T12:00:00.000Z');
        const awaits = { reason: POSTBACK_AWAITS_PULL_NOTICE_REASON };
        await port().insert({
          received_at: from,
          partner: 'involve',
          outcome: 'dropped',
          ...awaits,
          conversion_id: 'EDGE-FROM',
        });
        await port().insert({
          received_at: to,
          partner: 'involve',
          outcome: 'dropped',
          ...awaits,
          conversion_id: 'EDGE-TO',
        });
        await port().insert({
          received_at: noon,
          partner: 'involveX',
          outcome: 'dropped',
          ...awaits,
          conversion_id: 'LONGER',
        });
        await port().insert({
          received_at: noon,
          partner: 'involve',
          outcome: 'held',
          ...awaits,
          conversion_id: 'OTHER-OUTCOME',
        });
        await expect(
          port().awaitingPullGroups('involve', from, to),
        ).resolves.toEqual([{ _id: 'EDGE-FROM', count: 1, latest_at: from }]);
        expect(await readStored()).toHaveLength(5);
      });

      it('awaiting-pull: a notice 364 days old is read and one 366 days old is not', async () => {
        const now = Date.now();
        const at364 = new Date(now - 364 * DAY_MS);
        const at366 = new Date(now - 366 * DAY_MS + 60_000);
        const base = {
          outcome: 'dropped' as const,
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          partner: 'involve',
        };
        await port().insert({
          ...base,
          received_at: at364,
          conversion_id: 'D364',
        });
        await port().insert({
          ...base,
          received_at: at366,
          conversion_id: 'D366',
        });
        await expect(
          port().awaitingPullGroups(
            'involve',
            new Date(now - 400 * DAY_MS),
            new Date(now + DAY_MS),
          ),
        ).resolves.toEqual([{ _id: 'D364', count: 1, latest_at: at364 }]);
      });
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let zonePrisma: SpecPrismaClient;
      let database: string;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        zonePool = server.newPool();
        zonePrisma = await prismaOnPool(server.newPool(2));
      });

      afterAll(async () => {
        await zonePrisma?.$disconnect().catch(() => undefined);
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describePartnerOrderNoticePortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePrisma, zonePool, schema, brokenSchema),
      );
    });
  },
);
