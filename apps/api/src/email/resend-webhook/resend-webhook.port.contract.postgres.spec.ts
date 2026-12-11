import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeResendWebhookLedgerContract,
  describeResendWebhookMemberAddressContract,
  describeResendWebhookPortContract,
  type ContractIndex,
  type ContractLedger,
} from './resend-webhook.port.contract';
import { PostgresResendWebhookAdapter } from './resend-webhook.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function withSessionTimeZone<T>(
  pool: Pool,
  timeZone: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SELECT set_config('TimeZone', $1, false)`, [timeZone]);
    return await fn(client);
  } finally {
    await client
      .query(`SELECT set_config('TimeZone', 'UTC', false)`)
      .catch(() => undefined);
    client.release();
  }
}

const OUTCOME_DATE_KEYS = new Set([
  'delivered_at',
  'bounced_at',
  'failed_at',
  'suppressed_at',
]);

function reviveProviderOutcome(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (OUTCOME_DATE_KEYS.has(k) && typeof v === 'string') {
      out[k] = new Date(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

describePostgres('PostgresResendWebhookAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('resendwh');
    brokenSchema = await server.createSchema('resendwhbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".resend_webhook_events AS
      SELECT NULL::text AS id, NULL::text AS webhook_id, NULL::text AS event_type,
             NULL::text AS provider_message_id, NULL::timestamptz AS occurred_at,
             NULL::text AS outcome, NULL::text AS tag_event, NULL::text AS tag_category,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".notification_deliveries AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS channel,
             NULL::text AS provider_message_id, NULL::jsonb AS provider_outcome,
             NULL::boolean AS provider_outcome_is_null, NULL::text[] AS stored_absent_keys,
             NULL::timestamptz AS sent_at, NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".ops_alert_deliveries AS
      SELECT NULL::bigint AS id, NULL::text AS channel,
             NULL::text AS provider_message_id, NULL::jsonb AS provider_outcome,
             NULL::boolean AS provider_outcome_is_null, NULL::text[] AS stored_absent_keys,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".users AS
      SELECT NULL::text AS id, NULL::text AS email, NULL::text[] AS stored_null_keys,
             NULL::timestamptz AS email_undeliverable_at,
             NULL::text AS email_undeliverable_reason,
             NULL::text AS email_undeliverable_fingerprint,
             NULL::timestamptz AS email_undeliverable_cleared_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const truncateAll = async () => {
    await pool.query(
      `TRUNCATE "${schema}".resend_webhook_events, "${schema}".notification_deliveries, "${schema}".ops_alert_deliveries, "${schema}".users RESTART IDENTITY CASCADE`,
    );
  };

  const listedPgIndexes = async (
    tableName: string,
  ): Promise<ContractIndex[]> => {
    const { rows } = await pool.query<{
      name: string;
      is_unique: boolean;
      indexdef: string;
    }>(
      `
      SELECT
        c.relname AS name,
        ix.indisunique AS is_unique,
        pg_get_indexdef(ix.indexrelid) AS indexdef
      FROM pg_index ix
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class c ON c.oid = ix.indexrelid
      WHERE n.nspname = $1
        AND t.relname = $2
        AND NOT ix.indisprimary
      ORDER BY c.relname ASC
      `,
      [schema, tableName],
    );
    return rows.map((r) => {
      const colMatch = /\(([^)]+)\)/.exec(r.indexdef);
      const col = colMatch ? colMatch[1].trim() : 'unknown';
      return {
        name: r.name,
        key: { [col]: 1 },
        ...(r.is_unique ? { unique: true } : {}),
      };
    });
  };

  describeResendWebhookPortContract('Postgres', () => ({
    port: () => new PostgresResendWebhookAdapter(pool, schema),
    reset: async () => {
      await truncateAll();
      await pool.query(`
        DROP INDEX IF EXISTS
          "${schema}".uniq_resend_webhook_event_id,
          "${schema}".ttl_resend_webhook_event_created_at,
          "${schema}".notification_deliveries_provider_message_id_idx,
          "${schema}".ops_alert_deliveries_provider_message_id_idx
      `);
    },
    expectedIndexes: () => ({
      inbox: [
        {
          name: 'ttl_resend_webhook_event_created_at',
          key: { created_at: 1 },
        },
        {
          name: 'uniq_resend_webhook_event_id',
          key: { webhook_id: 1 },
          unique: true,
        },
      ],
      notificationLedger: [
        {
          name: 'notification_deliveries_provider_message_id_idx',
          key: { provider_message_id: 1 },
        },
      ],
      opsAlertLedger: [
        {
          name: 'ops_alert_deliveries_provider_message_id_idx',
          key: { provider_message_id: 1 },
        },
      ],
    }),
    indexes: async () => ({
      inbox: await listedPgIndexes('resend_webhook_events'),
      notificationLedger: (
        await listedPgIndexes('notification_deliveries')
      ).filter(
        (idx) => idx.name === 'notification_deliveries_provider_message_id_idx',
      ),
      opsAlertLedger: (await listedPgIndexes('ops_alert_deliveries')).filter(
        (idx) => idx.name === 'ops_alert_deliveries_provider_message_id_idx',
      ),
    }),
    storedEvents: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM "${schema}".resend_webhook_events ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const out: Record<string, unknown> = {
          webhook_id: r.webhook_id,
          event_type: r.event_type,
          occurred_at: r.occurred_at,
          outcome: r.outcome,
        };
        if (r.provider_message_id !== null) {
          out.provider_message_id = r.provider_message_id;
        }
        if (r.tag_event !== null) out.tag_event = r.tag_event;
        if (r.tag_category !== null) out.tag_category = r.tag_category;
        if (r.created_at !== null) out.createdAt = r.created_at;
        if (r.updated_at !== null) out.updatedAt = r.updated_at;
        return out;
      });
    },
    storeRaw: async (row) => {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString().toLowerCase()
          : randomBytes(12).toString('hex');
      await pool.query(
        `INSERT INTO "${schema}".resend_webhook_events (
          id, webhook_id, event_type, provider_message_id,
          occurred_at, outcome, tag_event, tag_category,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8, $9::timestamptz, $10::timestamptz)`,
        [
          id,
          row.webhook_id,
          row.event_type,
          row.provider_message_id ?? null,
          (row.occurred_at as Date).toISOString(),
          row.outcome,
          row.tag_event ?? null,
          row.tag_category ?? null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        ],
      );
    },
    brokenPort: () => new PostgresResendWebhookAdapter(pool, brokenSchema),
  }));

  const has = (row: Record<string, unknown>, key: string) =>
    Object.prototype.hasOwnProperty.call(row, key);

  describeResendWebhookLedgerContract('Postgres', () => ({
    port: () => new PostgresResendWebhookAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".notification_deliveries, "${schema}".ops_alert_deliveries RESTART IDENTITY CASCADE`,
      );
    },
    storeLedgerRow: async (ledger: ContractLedger, row) => {
      const idHex =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString().toLowerCase()
          : randomBytes(12).toString('hex');
      const outcomeIsNull =
        has(row, 'provider_outcome') && row.provider_outcome === null;
      const outcomeJson =
        row.provider_outcome && typeof row.provider_outcome === 'object'
          ? JSON.stringify(row.provider_outcome)
          : null;

      if (ledger === 'notification') {
        const absentKeys: string[] = [];
        for (const k of [
          'user_id',
          'event_key',
          'idempotency_key',
          'status',
          'provider_message_id',
          'provider_outcome',
          'sent_at',
          'createdAt',
          'updatedAt',
        ]) {
          if (!has(row, k)) absentKeys.push(k);
        }
        const nullKeys: string[] = [];
        if (
          has(row, 'provider_message_id') &&
          row.provider_message_id === null
        ) {
          nullKeys.push('provider_message_id');
        }
        await pool.query(
          `INSERT INTO "${schema}".notification_deliveries (
            id, user_id, event_key, channel, idempotency_key, status,
            provider_message_id, provider_outcome, provider_outcome_is_null,
            sent_at, stored_absent_keys, stored_null_keys, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8::jsonb, $9,
            $10::timestamptz, $11::text[], $12::text[], $13::timestamptz, $14::timestamptz
          )`,
          [
            idHex,
            row.user_id instanceof Types.ObjectId
              ? row.user_id.toHexString().toLowerCase()
              : (row.user_id ?? null),
            row.event_key ?? null,
            row.channel ?? null,
            row.idempotency_key ?? null,
            row.status ?? null,
            row.provider_message_id ?? null,
            outcomeJson,
            outcomeIsNull ? true : null,
            row.sent_at instanceof Date ? row.sent_at.toISOString() : null,
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
          ],
        );
        return;
      }

      const absentKeys: string[] = [];
      for (const k of [
        'recipient',
        'idempotency_key',
        'status',
        'provider_message_id',
        'provider_outcome',
        'sent_at',
      ]) {
        if (!has(row, k)) absentKeys.push(k);
      }
      const nullKeys: string[] = [];
      if (has(row, 'provider_message_id') && row.provider_message_id === null) {
        nullKeys.push('provider_message_id');
      }
      await pool.query(
        `INSERT INTO "${schema}".ops_alert_deliveries (
          object_id_hex, event_key, recipient, channel, idempotency_key,
          status, provider_message_id, provider_outcome, provider_outcome_is_null,
          sent_at, stored_absent_keys, stored_null_keys, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8::jsonb, $9,
          $10::timestamptz, $11::text[], $12::text[], $13::timestamptz, $14::timestamptz
        )`,
        [
          idHex,
          row.event_key ?? 'ops.synthetic',
          row.recipient ?? null,
          row.channel ?? 'email',
          row.idempotency_key ?? null,
          row.status ?? null,
          row.provider_message_id ?? null,
          outcomeJson,
          outcomeIsNull ? true : null,
          row.sent_at instanceof Date ? row.sent_at.toISOString() : null,
          absentKeys.length > 0 ? absentKeys : null,
          nullKeys.length > 0 ? nullKeys : null,
          row.createdAt instanceof Date
            ? row.createdAt.toISOString()
            : new Date().toISOString(),
          row.updatedAt instanceof Date
            ? row.updatedAt.toISOString()
            : new Date().toISOString(),
        ],
      );
    },
    ledgerRows: async (ledger: ContractLedger) => {
      if (ledger === 'notification') {
        const { rows } = await pool.query<Record<string, unknown>>(
          `SELECT * FROM "${schema}".notification_deliveries ORDER BY id ASC`,
        );
        return rows.map((r) => {
          const absent = new Set(
            (r.stored_absent_keys as string[] | null) ?? [],
          );
          const nulls = new Set((r.stored_null_keys as string[] | null) ?? []);
          const out: Record<string, unknown> = {
            _id: new Types.ObjectId(String(r.id)),
          };
          if (!absent.has('event_key') && r.event_key !== null) {
            out.event_key = r.event_key;
          }
          if (r.channel !== null) out.channel = r.channel;
          if (!absent.has('idempotency_key') && r.idempotency_key !== null) {
            out.idempotency_key = r.idempotency_key;
          }
          if (!absent.has('status') && r.status !== null) out.status = r.status;
          if (!absent.has('user_id') && r.user_id !== null) {
            out.user_id = new Types.ObjectId(String(r.user_id));
          }
          if (!absent.has('provider_message_id')) {
            if (r.provider_message_id !== null) {
              out.provider_message_id = r.provider_message_id;
            } else if (nulls.has('provider_message_id')) {
              out.provider_message_id = null;
            }
          }
          if (r.provider_outcome_is_null === true) {
            out.provider_outcome = null;
          } else {
            const revived = reviveProviderOutcome(r.provider_outcome);
            if (revived !== undefined) out.provider_outcome = revived;
          }
          if (r.sent_at !== null) out.sent_at = r.sent_at;
          if (!absent.has('createdAt') && r.created_at !== null) {
            out.createdAt = r.created_at;
          }
          if (!absent.has('updatedAt') && r.updated_at !== null) {
            out.updatedAt = r.updated_at;
          }
          return out;
        });
      }

      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM "${schema}".ops_alert_deliveries ORDER BY object_id_hex ASC NULLS LAST, id ASC`,
      );
      return rows.map((r) => {
        const absent = new Set((r.stored_absent_keys as string[] | null) ?? []);
        const nulls = new Set((r.stored_null_keys as string[] | null) ?? []);
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(r.object_id_hex)),
          event_key: r.event_key,
          channel: r.channel,
        };
        if (!absent.has('idempotency_key') && r.idempotency_key !== null) {
          out.idempotency_key = r.idempotency_key;
        }
        if (!absent.has('status') && r.status !== null) out.status = r.status;
        if (!absent.has('provider_message_id')) {
          if (r.provider_message_id !== null) {
            out.provider_message_id = r.provider_message_id;
          } else if (nulls.has('provider_message_id')) {
            out.provider_message_id = null;
          }
        }
        if (r.provider_outcome_is_null === true) {
          out.provider_outcome = null;
        } else {
          const revived = reviveProviderOutcome(r.provider_outcome);
          if (revived !== undefined) out.provider_outcome = revived;
        }
        if (r.created_at !== null) out.createdAt = r.created_at;
        if (r.updated_at !== null) out.updatedAt = r.updated_at;
        return out;
      });
    },
    brokenPort: () => new PostgresResendWebhookAdapter(pool, brokenSchema),
  }));

  describeResendWebhookMemberAddressContract('Postgres', () => ({
    port: () => new PostgresResendWebhookAdapter(pool, schema),
    supportsDuplicateEmails: false,
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".users RESTART IDENTITY CASCADE`);
    },
    storeMember: async (row) => {
      const idHex =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString().toLowerCase()
          : randomBytes(12).toString('hex');
      const nullKeys: string[] = [];
      for (const k of [
        'email',
        'email_undeliverable_cleared_at',
        'email_undeliverable_fingerprint',
      ]) {
        if (has(row, k) && row[k] === null) nullKeys.push(k);
      }
      const extra: Record<string, unknown> = {};
      if (has(row, 'name')) extra.name = row.name;
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, email, phone,
          email_undeliverable_at, email_undeliverable_reason,
          email_undeliverable_fingerprint, email_undeliverable_cleared_at,
          stored_null_keys, extra, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4,
          $5::timestamptz, $6,
          $7, $8::timestamptz,
          $9::text[], $10::jsonb, $11::timestamptz, $12::timestamptz
        )`,
        [
          idHex,
          `fb-${idHex}`,
          row.email ?? null,
          row.phone ?? null,
          row.email_undeliverable_at instanceof Date
            ? row.email_undeliverable_at.toISOString()
            : null,
          row.email_undeliverable_reason ?? null,
          row.email_undeliverable_fingerprint ?? null,
          row.email_undeliverable_cleared_at instanceof Date
            ? row.email_undeliverable_cleared_at.toISOString()
            : null,
          nullKeys.length > 0 ? nullKeys : null,
          Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        ],
      );
    },
    members: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM "${schema}".users ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const nulls = new Set((r.stored_null_keys as string[] | null) ?? []);
        const extra =
          r.extra && typeof r.extra === 'object'
            ? (r.extra as Record<string, unknown>)
            : {};
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(r.id)),
        };
        if (r.email !== null) out.email = r.email;
        else if (nulls.has('email')) out.email = null;
        if (has(extra, 'name')) out.name = extra.name;
        if (r.phone !== null) out.phone = r.phone;
        if (r.email_undeliverable_at !== null) {
          out.email_undeliverable_at = r.email_undeliverable_at;
        }
        if (r.email_undeliverable_reason !== null) {
          out.email_undeliverable_reason = r.email_undeliverable_reason;
        }
        if (r.email_undeliverable_fingerprint !== null) {
          out.email_undeliverable_fingerprint =
            r.email_undeliverable_fingerprint;
        } else if (nulls.has('email_undeliverable_fingerprint')) {
          out.email_undeliverable_fingerprint = null;
        }
        if (r.email_undeliverable_cleared_at !== null) {
          out.email_undeliverable_cleared_at = r.email_undeliverable_cleared_at;
        } else if (nulls.has('email_undeliverable_cleared_at')) {
          out.email_undeliverable_cleared_at = null;
        }
        if (r.created_at !== null) out.createdAt = r.created_at;
        if (r.updated_at !== null) out.updatedAt = r.updated_at;
        return out;
      });
    },
    brokenPort: () => new PostgresResendWebhookAdapter(pool, brokenSchema),
  }));

  describeZones(
    'PostgresResendWebhookAdapter America/New_York TimeZone parity',
    () => {
      it('preserves UTC timestamps across inbox, ledger, and user marks under non-UTC session TimeZone', async () => {
        await truncateAll();
        const userId = new Types.ObjectId('6a00000000000000000000c1');
        const occurredAt = new Date('2026-11-07T01:02:00.000Z');
        const markedAt = new Date('2026-11-07T02:03:04.500Z');

        await pool.query(
          `INSERT INTO "${schema}".notification_deliveries (
            id, event_key, channel, idempotency_key, status, provider_message_id, created_at, updated_at
          ) VALUES ($1, 'withdrawal.paid', 'email', 'tz-key-1', 'sent', 'em-tz-1', $2::timestamptz, $2::timestamptz)`,
          ['6a00000000000000000000c2', occurredAt.toISOString()],
        );
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, email) VALUES ($1, $2, 'tz@example.com')`,
          [userId.toHexString(), 'fb-tz-1'],
        );

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const adapter = new PostgresResendWebhookAdapter(client, schema);
          await adapter.ensureStorage();
          await adapter.insertOnce({
            webhook_id: 'msg_tz_1',
            event_type: 'email.bounced',
            provider_message_id: 'em-tz-1',
            occurred_at: occurredAt,
            outcome: 'notification',
          });
          const loaded = await adapter.findByWebhookId('msg_tz_1');
          expect(loaded?.occurred_at.toISOString()).toBe(
            occurredAt.toISOString(),
          );
          const matched = await adapter.recordMemberOutcome('em-tz-1', {
            field: 'bounced_at',
            at: occurredAt,
            bounceType: 'Permanent',
          });
          expect(matched).toBe('matched');
          const markRes = await adapter.markMemberAddressUndeliverable({
            userId,
            email: 'tz@example.com',
            fingerprint: 'fp-tz',
            reason: 'hard_bounce',
            at: markedAt,
            sentAt: occurredAt,
          });
          expect(markRes).toBe('marked');
        });
      });
    },
  );
});
