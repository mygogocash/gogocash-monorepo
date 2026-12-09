import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  type PgPoolConnection,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import type { EmailCountQuery } from 'src/notification/notification-delivery.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  eventIndexIsPlainDescending,
  PostgresOpsAlertDeliveryAdapter,
} from './ops-alert-delivery.postgres.adapter';
import { describeOpsAlertDeliveryPortContract } from './ops-alert-delivery.port.contract';

/**
 * #6416 Part 1a: `OpsAlertDeliveryPort` on a PostgreSQL 19, running the same
 * contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the database cases skip. Under
 * `GOGOCASH_TEST_PG=1` a missing server fails the file instead of skipping.
 * The stub cases below always run: they need no server.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ops-alert-delivery postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'ops_alert_deliveries';
const MIGRATION = '0011_ops_alert_deliveries.sql';
const ZONE = 'Asia/Bangkok';
const FROM = new Date('2026-11-15T17:00:00.000Z');
const TO = new Date('2026-11-16T17:00:00.000Z');
const OPTIONS = { maxTimeMS: 10_000 };

type Pool = ReturnType<TestPostgres['newPool']>;

const UTC_TEXT = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function asInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  return new Date(value);
}

/** One stored row in the shape the contract compares, nulls omitted. */
function storedRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined) continue;
    if (key === 'created_at') out.createdAt = asInstant(value);
    else if (key === 'updated_at') out.updatedAt = asInstant(value);
    else if (key === 'sent_at') out.sent_at = asInstant(value);
    else if (key === 'batch_size') out.batch_size = Number(value);
    else out[key] = value;
  }
  return out;
}

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT event_key, recipient, channel, idempotency_key, status,
            provider_message_id,
            ${UTC_TEXT('sent_at')} AS sent_at,
            provider_error_kind, batch_size, provider_outcome,
            ${UTC_TEXT('created_at')} AS created_at,
            ${UTC_TEXT('updated_at')} AS updated_at
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map(storedRow);
}

async function insertOutside(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const created =
    row.createdAt instanceof Date
      ? row.createdAt
      : new Date('2026-11-01T00:00:00.000Z');
  const updated = row.updatedAt instanceof Date ? row.updatedAt : created;
  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       event_key, recipient, channel, idempotency_key, status,
       provider_message_id, sent_at, provider_error_kind, batch_size,
       provider_outcome, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
    [
      row.event_key,
      row.recipient,
      row.channel,
      'idempotency_key' in row ? row.idempotency_key : null,
      row.status,
      row.provider_message_id ?? null,
      row.sent_at ?? null,
      row.provider_error_kind ?? null,
      row.batch_size ?? null,
      row.provider_outcome === undefined
        ? null
        : JSON.stringify(row.provider_outcome),
      created.toISOString(),
      updated.toISOString(),
    ],
  );
}

function harness(
  pool: Pool,
  schema: string,
  variants: {
    unindexed: string;
    narrowed: string;
    ascending: string;
    missing: string;
    broken: string;
  },
) {
  let key = 0;
  return {
    countReads: () => ({
      rowFor: (seed: {
        event_key: string;
        channel: string;
        status: string;
        createdAt: Date;
        sent_at?: Date;
        provider_error_kind?: string;
      }) => ({
        recipient: 'ops-mailbox@example.com',
        idempotency_key: `${seed.event_key}:${seed.channel}:${(key += 1)}`,
        updatedAt: seed.createdAt,
        ...seed,
      }),
      read: (query: EmailCountQuery, options: { maxTimeMS: number }) =>
        new PostgresOpsAlertDeliveryAdapter(pool, schema).outcomeCountsByAlert(
          query,
          options,
        ),
      readBroken: (query: EmailCountQuery, options: { maxTimeMS: number }) =>
        new PostgresOpsAlertDeliveryAdapter(
          pool,
          variants.broken,
        ).outcomeCountsByAlert(query, options),
      reset: async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      },
      seed: async (rows: Array<Record<string, unknown>>) => {
        for (const row of rows) await insertOutside(pool, schema, row);
      },
    }),
    countIndex: () => ({
      indexed: () =>
        new PostgresOpsAlertDeliveryAdapter(pool, schema).countIndexReady(),
      unindexed: () =>
        new PostgresOpsAlertDeliveryAdapter(
          pool,
          variants.unindexed,
        ).countIndexReady(),
      narrowed: () =>
        new PostgresOpsAlertDeliveryAdapter(
          pool,
          variants.narrowed,
        ).countIndexReady(),
      missing: () =>
        new PostgresOpsAlertDeliveryAdapter(
          pool,
          variants.missing,
        ).countIndexReady(),
      broken: () =>
        new PostgresOpsAlertDeliveryAdapter(
          pool,
          variants.broken,
        ).countIndexReady(),
    }),
  };
}

function scripted(answers: unknown[]): PgPoolExecutor {
  let calls = 0;
  const next = () => {
    const value = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (value instanceof Error) return Promise.reject(value);
    return Promise.resolve(value);
  };
  const self: PgPoolExecutor = {
    query: () => next() as Promise<never[]>,
    queryOne: () => next() as Promise<null>,
    execute: () => next() as Promise<number>,
    runWithStatementTimeout: (_timeout, fn) => fn(self),
    runInPoolTransaction: (fn) => fn(self),
  };
  return self;
}

describe('PostgresOpsAlertDeliveryAdapter stubs (no server)', () => {
  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(
      () => new PostgresOpsAlertDeliveryAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  it('countIndexReady throws when the existence read fails, and does not answer false', async () => {
    const db = scripted([new Error('catalog down')]);
    await expect(
      new PostgresOpsAlertDeliveryAdapter(db, 'main').countIndexReady(),
    ).rejects.toThrow('catalog down');
  });

  it('countIndexReady answers false when the relation is absent and does not read again', async () => {
    let calls = 0;
    const db: PgPoolExecutor = {
      query: () => {
        calls += 1;
        return Promise.resolve([]);
      },
      queryOne: () => Promise.resolve(null),
      execute: () => Promise.resolve(0),
      runWithStatementTimeout: (_timeout, fn) => fn(db),
      runInPoolTransaction: (fn) => fn(db),
    };
    await expect(
      new PostgresOpsAlertDeliveryAdapter(db, 'main').countIndexReady(),
    ).resolves.toBe(false);
    expect(calls).toBe(1);
  });

  it('countIndexReady throws when a later read fails after the relation is found', async () => {
    let calls = 0;
    const db: PgPoolExecutor = {
      query: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve([{ relkind: 'r' }] as never[]);
        return Promise.reject(new Error('index catalog down'));
      },
      queryOne: () => Promise.resolve(null),
      execute: () => Promise.resolve(0),
      runWithStatementTimeout: (_timeout, fn) => fn(db),
      runInPoolTransaction: (fn) => fn(db),
    };
    await expect(
      new PostgresOpsAlertDeliveryAdapter(db, 'main').countIndexReady(),
    ).rejects.toThrow('index catalog down');
    expect(calls).toBe(2);
  });

  it('outcomeCountsByAlert throws when the timeout statement fails, and does not answer empty', async () => {
    const db: PgPoolExecutor = {
      query: () => Promise.resolve([]),
      queryOne: () => Promise.resolve(null),
      execute: () => Promise.resolve(0),
      runWithStatementTimeout: () =>
        Promise.reject(new Error('timeout refused')),
      runInPoolTransaction: () => Promise.reject(new Error('timeout refused')),
    };
    await expect(
      new PostgresOpsAlertDeliveryAdapter(db, 'main').outcomeCountsByAlert(
        {
          keys: ['ops.withdrawal.sla_due'],
          channels: ['email'],
          from: FROM,
          to: TO,
        },
        OPTIONS,
      ),
    ).rejects.toThrow('timeout refused');
  });

  it('outcomeCountsByAlert throws when the grouped read fails after the timeout is set', async () => {
    let reads = 0;
    const tx = {
      query: () => {
        reads += 1;
        return Promise.reject(new Error('group read down'));
      },
      queryOne: () => Promise.resolve(null),
      execute: () => Promise.resolve(0),
    };
    const db: PgPoolExecutor = {
      query: () => Promise.resolve([]),
      queryOne: () => Promise.resolve(null),
      execute: () => Promise.resolve(0),
      runWithStatementTimeout: (_timeout, fn) => fn(tx),
      runInPoolTransaction: (fn) => fn(tx),
    };
    await expect(
      new PostgresOpsAlertDeliveryAdapter(db, 'main').outcomeCountsByAlert(
        {
          keys: ['ops.withdrawal.sla_due'],
          channels: ['email'],
          from: FROM,
          to: TO,
        },
        OPTIONS,
      ),
    ).rejects.toThrow('group read down');
    expect(reads).toBe(1);
  });

  it('accepts only event_key then created_at DESC, and refuses ASC', () => {
    const descending = {
      definition:
        'CREATE INDEX i ON s.ops_alert_deliveries USING btree (event_key, created_at DESC)',
      is_unique: false,
      is_partial: false,
    };
    const ascending = {
      ...descending,
      definition:
        'CREATE INDEX i ON s.ops_alert_deliveries USING btree (event_key, created_at)',
    };
    expect(eventIndexIsPlainDescending(descending)).toBe(true);
    expect(eventIndexIsPlainDescending(ascending)).toBe(false);
    expect(
      eventIndexIsPlainDescending({ ...descending, is_partial: true }),
    ).toBe(false);
    expect(
      eventIndexIsPlainDescending({ ...descending, is_unique: true }),
    ).toBe(false);
  });
});

describePostgres(
  'PostgresOpsAlertDeliveryAdapter on PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let variants: {
      unindexed: string;
      narrowed: string;
      ascending: string;
      missing: string;
      broken: string;
    };

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      variants = {
        unindexed: await server.createSchema('unindexed'),
        narrowed: await server.createSchema('narrowed'),
        ascending: await server.createSchema('ascending'),
        missing: await server.createSchema('missing'),
        broken: await server.createSchema('broken'),
      };
      pool = server.newPool();
      await applyMigrationFile(pool, MIGRATION, schema);
      for (const name of [
        variants.unindexed,
        variants.narrowed,
        variants.ascending,
      ]) {
        await applyMigrationFile(pool, MIGRATION, name);
      }
      await pool.query(
        `DROP INDEX "${variants.unindexed}".ops_alert_deliveries_event_key_created_at_idx`,
      );
      await pool.query(
        `DROP INDEX "${variants.narrowed}".ops_alert_deliveries_event_key_created_at_idx`,
      );
      await pool.query(
        `CREATE INDEX narrowed_event ON "${variants.narrowed}".${TABLE}
           (event_key, created_at DESC) WHERE status = 'sent'`,
      );
      await pool.query(
        `DROP INDEX "${variants.ascending}".ops_alert_deliveries_event_key_created_at_idx`,
      );
      await pool.query(
        `CREATE INDEX ascending_event ON "${variants.ascending}".${TABLE}
           (event_key, created_at)`,
      );
      await pool.query(
        `CREATE VIEW "${variants.broken}".${TABLE} AS
         SELECT (1 / 0)::text AS event_key`,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeOpsAlertDeliveryPortContract('PostgreSQL', () =>
      harness(pool, schema, variants),
    );

    const port = () => new PostgresOpsAlertDeliveryAdapter(pool, schema);
    const query = (over: Partial<EmailCountQuery> = {}): EmailCountQuery => ({
      keys: ['ops.withdrawal.sla_due', 'ops.withdrawal.paid'],
      channels: ['email', 'push'],
      from: FROM,
      to: TO,
      ...over,
    });

    describe('missing-field and scope-widening', () => {
      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      it.each([
        'event_key',
        'recipient',
        'channel',
        'status',
        'created_at',
        'updated_at',
      ])(
        'refuses a row that lacks %s, and the counts stay empty',
        async (column) => {
          const columns = [
            'event_key',
            'recipient',
            'channel',
            'status',
            'created_at',
            'updated_at',
          ];
          const values: Record<string, string> = {
            event_key: `'ops.withdrawal.sla_due'`,
            recipient: `'ops@example.test'`,
            channel: `'email'`,
            status: `'sent'`,
            created_at: `'2026-11-15T17:00:00.000Z'::timestamptz`,
            updated_at: `'2026-11-15T17:00:00.000Z'::timestamptz`,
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
          await expect(
            port().outcomeCountsByAlert(query(), OPTIONS),
          ).resolves.toEqual([]);
        },
      );

      it('counts the exact key and channel, not a prefix, another case, another channel or another day stored first', async () => {
        const at = new Date('2026-11-15T18:00:00.000Z');
        const decoys: Array<Record<string, unknown>> = [
          {
            event_key: 'ops.withdrawal.sla_due-extra',
            channel: 'email',
            status: 'sent',
            createdAt: at,
            sent_at: at,
          },
          {
            event_key: 'OPS.withdrawal.sla_due',
            channel: 'email',
            status: 'sent',
            createdAt: at,
            sent_at: at,
          },
          {
            event_key: 'ops.withdrawal.sla_due',
            channel: 'fax',
            status: 'sent',
            createdAt: at,
            sent_at: at,
          },
          {
            event_key: 'ops.daily_report',
            channel: 'email',
            status: 'sent',
            createdAt: at,
            sent_at: at,
          },
          {
            event_key: 'ops.withdrawal.sla_due',
            channel: 'email',
            status: 'sent',
            createdAt: new Date('2026-11-15T16:59:59.999Z'),
            sent_at: at,
          },
        ];
        for (const row of decoys) {
          await insertOutside(pool, schema, {
            recipient: 'decoy@example.test',
            idempotency_key: `decoy:${row.event_key}:${row.channel}:${String(row.createdAt)}`,
            ...row,
          });
        }
        await insertOutside(pool, schema, {
          event_key: 'ops.withdrawal.sla_due',
          recipient: 'ops@example.test',
          channel: 'email',
          idempotency_key: 'wanted',
          status: 'sent',
          createdAt: at,
          sent_at: at,
        });
        const groups = await port().outcomeCountsByAlert(query(), OPTIONS);
        expect(groups).toEqual([
          {
            _id: {
              event_key: 'ops.withdrawal.sla_due',
              channel: 'email',
              status: 'sent',
            },
            count: 1,
            last_sent_at: at,
          },
        ]);
        const stored = await readStored(pool, schema);
        expect(stored).toHaveLength(6);
        expect(
          stored.filter((row) => row.recipient === 'decoy@example.test'),
        ).toHaveLength(5);
      });

      it('a tie of two alerts stays two groups, and rows on both sides of Bangkok midnight stay apart', async () => {
        const inside = new Date('2026-11-15T17:00:00.000Z');
        const late = new Date('2026-11-16T16:59:59.999Z');
        const outside = new Date('2026-11-16T17:00:00.000Z');
        const before = new Date('2026-11-15T16:59:59.999Z');
        const rows = [
          ['ops.withdrawal.sla_due', inside],
          ['ops.withdrawal.sla_due', late],
          ['ops.withdrawal.paid', inside],
          ['ops.withdrawal.paid', late],
          ['ops.withdrawal.sla_due', before],
          ['ops.withdrawal.sla_due', outside],
        ] as const;
        for (const [eventKey, createdAt] of rows) {
          await insertOutside(pool, schema, {
            event_key: eventKey,
            recipient: 'ops@example.test',
            channel: 'email',
            idempotency_key: `${eventKey}:${createdAt.toISOString()}`,
            status: 'claimed',
            createdAt,
          });
        }
        const groups = await port().outcomeCountsByAlert(query(), OPTIONS);
        expect(groups).toHaveLength(2);
        expect(groups.map((group) => group.count).sort()).toEqual([2, 2]);
        expect(groups.map((group) => group._id.event_key).sort()).toEqual([
          'ops.withdrawal.paid',
          'ops.withdrawal.sla_due',
        ]);
        const stored = await readStored(pool, schema);
        expect(stored).toHaveLength(6);
      });

      it('countIndexReady is false for the same columns ascending', async () => {
        await expect(
          new PostgresOpsAlertDeliveryAdapter(
            pool,
            variants.ascending,
          ).countIndexReady(),
        ).resolves.toBe(false);
      });

      it('keeps the partial unique idempotency index and the descending event index', async () => {
        const indexes = await pool.query<{
          indexname: string;
          indexdef: string;
        }>(
          `SELECT indexname, indexdef FROM pg_indexes
           WHERE schemaname = $1 AND tablename = $2
           ORDER BY indexname`,
          [schema, TABLE],
        );
        const byName = new Map(
          indexes.rows.map((row) => [row.indexname, row.indexdef]),
        );
        expect(byName.get('uniq_ops_alert_delivery_idempotency_key')).toMatch(
          /UNIQUE INDEX .+ \(idempotency_key\) WHERE \(\(idempotency_key IS NOT NULL\) AND \(idempotency_key <> ''::text\)\)/,
        );
        expect(
          byName.get('ops_alert_deliveries_event_key_created_at_idx'),
        ).toMatch(/\(event_key, created_at DESC\)/);
        expect(
          byName.get('ops_alert_deliveries_event_key_channel_created_at_idx'),
        ).toMatch(/\(event_key, channel, created_at\)/);
        expect(
          byName.get('ops_alert_deliveries_provider_message_id_idx'),
        ).toMatch(/\(provider_message_id\)/);
      });
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        zonePool = server.newPool();
      });

      afterAll(async () => {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeOpsAlertDeliveryPortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePool, schema, variants),
      );
    });
  },
);
