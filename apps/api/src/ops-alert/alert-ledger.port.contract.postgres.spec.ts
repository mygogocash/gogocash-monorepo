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

import { PostgresAlertLedgerAdapter } from './alert-ledger.postgres.adapter';
import type { AlertLedgerClaim } from './alert-ledger.port';
import { describeAlertLedgerPortContract } from './alert-ledger.port.contract';
import type { OpsAlertSql } from './ops-alert-delivery.postgres.adapter';

/**
 * #6416 Part 1a: `AlertLedgerPort` on a PostgreSQL 19, running the same
 * contract as the MongoDB adapter. The database cases skip without
 * `POSTGRES_TEST_BIN` or `POSTGRES_TEST_URL`. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file. The stub cases always run.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[alert-ledger postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'ops_alert_deliveries';
const MIGRATION = '0010_ops_alert_deliveries.sql';
const ZONE = 'Asia/Bangkok';
const INDEX = 'uniq_ops_alert_delivery_idempotency_key';

const CLAIM: AlertLedgerClaim = {
  event_key: 'ops.conversion.save_failed',
  recipient: 'ops@example.test',
  channel: 'email',
  idempotency_key: 'ops.conversion.save_failed:email:occ-1',
};

type Pool = ReturnType<TestPostgres['newPool']>;

const UTC_TEXT = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function storedRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined) continue;
    if (key === 'created_at') out.createdAt = new Date(String(value));
    else if (key === 'updated_at') out.updatedAt = new Date(String(value));
    else if (key === 'sent_at') out.sent_at = new Date(String(value));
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
      row.status ?? 'claimed',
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

function violation(index: string): Error {
  const error = new Error('unique violation') as Error & {
    meta: {
      driverAdapterError: {
        cause: { originalCode: string; constraint: { index: string } };
      };
    };
  };
  error.meta = {
    driverAdapterError: {
      cause: { originalCode: '23505', constraint: { index } },
    },
  };
  return error;
}

describe('PostgresAlertLedgerAdapter stubs (no server)', () => {
  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as SpecPrismaClient;
    expect(() => new PostgresAlertLedgerAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  it('an empty key throws and is not duplicate', async () => {
    const prisma = {
      $executeRaw: () => Promise.resolve(1),
    } as unknown as OpsAlertSql;
    await expect(
      new PostgresAlertLedgerAdapter(prisma, 'main').claim({
        ...CLAIM,
        idempotency_key: '',
      }),
    ).rejects.toThrow(/idempotency key/);
  });

  it('23505 on the idempotency index answers duplicate', async () => {
    const prisma = {
      $executeRaw: () => Promise.reject(violation(INDEX)),
    } as unknown as OpsAlertSql;
    await expect(
      new PostgresAlertLedgerAdapter(prisma, 'main').claim(CLAIM),
    ).resolves.toBe('duplicate');
  });

  it('23505 on another constraint throws and is not duplicate', async () => {
    const prisma = {
      $executeRaw: () => Promise.reject(violation('ops_alert_deliveries_pkey')),
    } as unknown as OpsAlertSql;
    await expect(
      new PostgresAlertLedgerAdapter(prisma, 'main').claim(CLAIM),
    ).rejects.toThrow('unique violation');
  });

  it('markFailed throws when the write fails, and does not answer', async () => {
    const prisma = {
      $executeRaw: () => Promise.reject(new Error('update down')),
    } as unknown as OpsAlertSql;
    await expect(
      new PostgresAlertLedgerAdapter(prisma, 'main').markFailed(
        CLAIM.idempotency_key,
        'network',
      ),
    ).rejects.toThrow('update down');
  });

  it('markSent throws when the write fails, and does not answer', async () => {
    const prisma = {
      $executeRaw: () => Promise.reject(new Error('update down')),
    } as unknown as OpsAlertSql;
    await expect(
      new PostgresAlertLedgerAdapter(prisma, 'main').markSent(
        CLAIM.idempotency_key,
        'msg-9',
        new Date('2026-11-16T05:00:00.000Z'),
      ),
    ).rejects.toThrow('update down');
  });
});

describePostgres('PostgresAlertLedgerAdapter on PostgreSQL (#6416)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: SpecPrismaClient;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, MIGRATION, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT (1/0)::bigint AS id, ''::text AS event_key`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeAlertLedgerPortContract('PostgreSQL', () => ({
    port: () => new PostgresAlertLedgerAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: () => readStored(pool, schema),
    store: (row) => insertOutside(pool, schema, row),
    brokenPort: () => new PostgresAlertLedgerAdapter(prisma, brokenSchema),
  }));

  const port = () => new PostgresAlertLedgerAdapter(prisma, schema);

  describe('missing-field, scope-widening, and the last write', () => {
    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    it.each(['event_key', 'recipient', 'channel', 'status'])(
      'refuses a claim row that lacks %s',
      async (column) => {
        const columns = ['event_key', 'recipient', 'channel', 'status'];
        const values: Record<string, string> = {
          event_key: `'ops.conversion.save_failed'`,
          recipient: `'ops@example.test'`,
          channel: `'email'`,
          status: `'claimed'`,
        };
        const kept = columns.filter((name) => name !== column);
        const withTimes = [...kept, 'created_at', 'updated_at'];
        const literals = [
          ...kept.map((name) => values[name]),
          `'2026-11-01T00:00:00.000Z'::timestamptz`,
          `'2026-11-01T00:00:00.000Z'::timestamptz`,
        ];
        const error = await pool
          .query(
            `INSERT INTO "${schema}".${TABLE} (${withTimes.join(', ')})
             VALUES (${literals.join(', ')})`,
          )
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(sqlStateOf(error)).toBe('23502');
        expect(await readStored(pool, schema)).toEqual([]);
      },
    );

    it('two rows with an empty key both stay stored', async () => {
      await insertOutside(pool, schema, {
        event_key: 'ops.conversion.save_failed',
        recipient: 'one@example.test',
        channel: 'email',
        idempotency_key: '',
        status: 'claimed',
      });
      const second = await insertOutside(pool, schema, {
        event_key: 'ops.daily_report',
        recipient: 'two@example.test',
        channel: 'email',
        idempotency_key: '',
        status: 'claimed',
      }).then(
        () => 'stored',
        () => 'refused',
      );
      expect(second).toBe('stored');
      const rows = await readStored(pool, schema);
      expect(rows.filter((row) => row.idempotency_key === '')).toHaveLength(2);
    });

    it('a claim leaves a prefix, another case, an empty key and a failed decoy untouched', async () => {
      await insertOutside(pool, schema, {
        event_key: 'ops.conversion.save_failed',
        recipient: 'decoy@example.test',
        channel: 'email',
        idempotency_key: 'ops.conversion.save_failed:email:occ-1-extra',
        status: 'claimed',
      });
      await insertOutside(pool, schema, {
        event_key: 'ops.conversion.save_failed',
        recipient: 'case@example.test',
        channel: 'email',
        idempotency_key: 'OPS.conversion.save_failed:email:occ-1',
        status: 'claimed',
      });
      await insertOutside(pool, schema, {
        event_key: 'ops.conversion.save_failed',
        recipient: 'empty@example.test',
        channel: 'sms',
        idempotency_key: '',
        status: 'failed',
        provider_error_kind: 'network',
      });
      await insertOutside(pool, schema, {
        event_key: 'ops.daily_report',
        recipient: 'failed@example.test',
        channel: 'push',
        idempotency_key: 'ops.daily_report:push:old',
        status: 'failed',
        provider_error_kind: 'rejected',
        createdAt: new Date('2020-01-01T00:00:00.000Z'),
      });

      await expect(port().claim(CLAIM)).resolves.toBe('claimed');

      const rows = await readStored(pool, schema);
      expect(rows).toHaveLength(5);
      expect(rows.map((row) => row.recipient)).toEqual([
        'decoy@example.test',
        'case@example.test',
        'empty@example.test',
        'failed@example.test',
        'ops@example.test',
      ]);
      expect(rows[2]).toEqual(
        expect.objectContaining({
          status: 'failed',
          provider_error_kind: 'network',
          channel: 'sms',
          idempotency_key: '',
        }),
      );
      expect(rows[3]).toEqual(
        expect.objectContaining({
          status: 'failed',
          provider_error_kind: 'rejected',
          createdAt: new Date('2020-01-01T00:00:00.000Z'),
        }),
      );
    });

    it('marks touch only the exact key, and a failed row stays after a later claim', async () => {
      await insertOutside(pool, schema, {
        event_key: 'other',
        recipient: 'decoy@example.test',
        channel: 'fax',
        idempotency_key: 'other:fax:1',
        status: 'claimed',
      });
      await port().claim(CLAIM);
      await port().claim({
        ...CLAIM,
        event_key: 'ops.daily_report',
        idempotency_key: 'ops.daily_report:email:2026-11-16',
      });
      await port().markFailed(CLAIM.idempotency_key, 'network');
      await port().claim({
        ...CLAIM,
        event_key: 'ops.later',
        idempotency_key: 'ops.later:email:1',
      });
      const rows = await readStored(pool, schema);
      const failed = rows.find(
        (row) => row.idempotency_key === CLAIM.idempotency_key,
      );
      const decoy = rows.find((row) => row.idempotency_key === 'other:fax:1');
      expect(failed).toEqual(
        expect.objectContaining({
          status: 'failed',
          provider_error_kind: 'network',
        }),
      );
      expect(failed?.sent_at).toBeUndefined();
      expect(decoy).toEqual(
        expect.objectContaining({
          status: 'claimed',
          recipient: 'decoy@example.test',
          channel: 'fax',
        }),
      );
      expect(decoy?.provider_error_kind).toBeUndefined();
      expect(rows.filter((row) => row.status === 'failed')).toHaveLength(1);
    });

    it('markSent of an equal time and of an earlier time both replace the row', async () => {
      jest.useFakeTimers({
        now: new Date('2026-11-16T05:00:00.000Z'),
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
      try {
        const equal = new Date('2026-11-16T05:00:00.000Z');
        const earlier = new Date('2026-11-16T04:00:00.000Z');
        await port().claim(CLAIM);
        await port().markSent(CLAIM.idempotency_key, 'msg-later', equal);
        jest.setSystemTime(equal);
        await port().markSent(CLAIM.idempotency_key, 'msg-equal', equal);
        let rows = await readStored(pool, schema);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            status: 'sent',
            provider_message_id: 'msg-equal',
            sent_at: equal,
            updatedAt: equal,
          }),
        );
        jest.setSystemTime(earlier);
        await port().markSent(CLAIM.idempotency_key, 'msg-earlier', earlier);
        rows = await readStored(pool, schema);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            status: 'sent',
            provider_message_id: 'msg-earlier',
            sent_at: earlier,
            updatedAt: earlier,
          }),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('a failed row is still stored with its fields, and nothing expires it', async () => {
      const old = new Date('2020-01-01T00:00:00.000Z');
      await insertOutside(pool, schema, {
        event_key: 'ops.conversion.save_failed',
        recipient: 'old@example.test',
        channel: 'email',
        idempotency_key: 'old-failed',
        status: 'failed',
        provider_error_kind: 'provider_error',
        createdAt: old,
        updatedAt: old,
      });
      await port().claim(CLAIM);
      const rows = await readStored(pool, schema);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          idempotency_key: 'old-failed',
          status: 'failed',
          provider_error_kind: 'provider_error',
          createdAt: old,
          updatedAt: old,
        }),
      );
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

    describeAlertLedgerPortContract(`PostgreSQL, ${ZONE}`, () => ({
      port: () => new PostgresAlertLedgerAdapter(zonePrisma, schema),
      reset: async () => {
        await zonePool.query(`TRUNCATE "${schema}".${TABLE}`);
      },
      stored: () => readStored(zonePool, schema),
      store: (row) => insertOutside(zonePool, schema, row),
      brokenPort: () =>
        new PostgresAlertLedgerAdapter(zonePrisma, brokenSchema),
    }));
  });
});
