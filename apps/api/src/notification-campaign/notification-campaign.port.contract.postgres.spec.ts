import mongoose, { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeNotificationCampaignPortContract } from './notification-campaign.port.contract';
import { PostgresNotificationCampaignAdapter } from './notification-campaign.postgres.adapter';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from './schemas/notification-campaign.schema';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[notification-campaign postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'notification_campaigns';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const referenceModel =
  mongoose.models[NotificationCampaignDoc.name] ??
  mongoose.model(NotificationCampaignDoc.name, NotificationCampaignSchema);

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function reviveAudit(raw: unknown): unknown {
  if (raw === null || raw === undefined || typeof raw !== 'object') return raw;
  const record = raw as Record<string, unknown>;
  if (typeof record.audited_at === 'string') {
    const parsed = new Date(record.audited_at);
    if (!Number.isNaN(parsed.getTime())) {
      return { ...record, audited_at: parsed };
    }
  }
  return raw;
}

function setMarked(
  out: Record<string, unknown>,
  key: string,
  val: string | null,
  isNull: boolean | null,
): void {
  if (val !== null) out[key] = new Date(val);
  else if (isNull === true) out[key] = null;
}

function harness(pool: Pool, schema: string, brokenSchema: string) {
  return {
    port: () => new PostgresNotificationCampaignAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    store: async (campaign: Record<string, unknown>) => {
      const has = (k: string) =>
        Object.prototype.hasOwnProperty.call(campaign, k);
      const markedTime = (k: string) => {
        if (!has(k))
          return { val: null as string | null, isNull: null as boolean | null };
        const v = campaign[k];
        if (v === null) return { val: null, isNull: true };
        return { val: asIso(v), isNull: null };
      };
      const scheduledAt = markedTime('scheduled_at');
      const leaseExpires = markedTime('schedule_lease_expires_at');
      const sendStarted = markedTime('send_started_at');
      const sentAt = markedTime('sent_at');
      const cancelledAt = markedTime('cancelled_at');
      const retractedAt = markedTime('retracted_at');
      const sendBack = campaign.send_back as
        { note?: string; by?: string; at?: Date | string } | null | undefined;

      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (
           id, name, market, status, copy, audience, channels, path,
           scheduled_at, scheduled_at_is_null,
           scheduled_recipient_count, schedule_actual_recipient_count,
           schedule_review_reason, schedule_lease_token,
           schedule_lease_expires_at, schedule_lease_expires_at_is_null,
           schedule_attempts, send_token,
           send_started_at, send_started_at_is_null,
           sent_at, sent_at_is_null,
           cancelled_at, cancelled_at_is_null,
           recipient_count, dispatched_count,
           sent_by, category, expires_at,
           retracted_at, retracted_at_is_null,
           retracted_by, retract_reason,
           created_by, updated_by,
           approved_by, approved_at, approved_content_hash,
           send_back_note, send_back_by, send_back_at,
           approval_required, audience_audit,
           created_at, updated_at, version
         ) VALUES (
           $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::text[], $8,
           $9::timestamptz, $10,
           $11::numeric, $12::bigint,
           $13, $14,
           $15::timestamptz, $16,
           $17::bigint, $18,
           $19::timestamptz, $20,
           $21::timestamptz, $22,
           $23::timestamptz, $24,
           $25::bigint, $26::bigint,
           $27, $28, $29::timestamptz,
           $30::timestamptz, $31,
           $32, $33,
           $34, $35,
           $36, $37::timestamptz, $38,
           $39, $40, $41::timestamptz,
           $42, $43::jsonb,
           $44::timestamptz, $45::timestamptz, $46
         )`,
        [
          String(campaign._id).toLowerCase(),
          campaign.name ?? null,
          campaign.market ?? null,
          campaign.status ?? null,
          campaign.copy !== undefined ? JSON.stringify(campaign.copy) : null,
          campaign.audience !== undefined
            ? JSON.stringify(campaign.audience)
            : null,
          Array.isArray(campaign.channels) ? campaign.channels : null,
          campaign.path ?? null,
          scheduledAt.val,
          scheduledAt.isNull,
          campaign.scheduled_recipient_count !== undefined
            ? String(campaign.scheduled_recipient_count)
            : null,
          campaign.schedule_actual_recipient_count !== undefined
            ? String(campaign.schedule_actual_recipient_count)
            : null,
          campaign.schedule_review_reason ?? null,
          campaign.schedule_lease_token ?? null,
          leaseExpires.val,
          leaseExpires.isNull,
          campaign.schedule_attempts !== undefined
            ? String(campaign.schedule_attempts)
            : null,
          campaign.send_token ?? null,
          sendStarted.val,
          sendStarted.isNull,
          sentAt.val,
          sentAt.isNull,
          cancelledAt.val,
          cancelledAt.isNull,
          campaign.recipient_count !== undefined
            ? String(campaign.recipient_count)
            : null,
          campaign.dispatched_count !== undefined
            ? String(campaign.dispatched_count)
            : null,
          campaign.sent_by ?? null,
          campaign.category ?? null,
          asIso(campaign.expires_at),
          retractedAt.val,
          retractedAt.isNull,
          campaign.retracted_by ?? null,
          campaign.retract_reason ?? null,
          campaign.created_by ?? null,
          campaign.updated_by ?? null,
          campaign.approved_by ?? null,
          asIso(campaign.approved_at),
          campaign.approved_content_hash ?? null,
          sendBack?.note ?? null,
          sendBack?.by ?? null,
          asIso(sendBack?.at),
          typeof campaign.approval_required === 'boolean'
            ? campaign.approval_required
            : null,
          campaign.audience_audit !== undefined
            ? JSON.stringify(campaign.audience_audit)
            : null,
          asIso(campaign.createdAt),
          asIso(campaign.updatedAt),
          typeof campaign.__v === 'number' ? campaign.__v : null,
        ],
      );
    },
    stored: async (id: Types.ObjectId) => {
      const result = await pool.query<Record<string, unknown>>(
        `SELECT id, name, market, status, copy, audience, channels, path,
                to_char(scheduled_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS scheduled_at,
                scheduled_at_is_null,
                scheduled_recipient_count::text AS scheduled_recipient_count,
                schedule_actual_recipient_count::text AS schedule_actual_recipient_count,
                schedule_review_reason, schedule_lease_token,
                to_char(schedule_lease_expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS schedule_lease_expires_at,
                schedule_lease_expires_at_is_null,
                schedule_attempts::text AS schedule_attempts,
                send_token,
                to_char(send_started_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS send_started_at,
                send_started_at_is_null,
                to_char(sent_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS sent_at,
                sent_at_is_null,
                to_char(cancelled_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS cancelled_at,
                cancelled_at_is_null,
                recipient_count::text AS recipient_count,
                dispatched_count::text AS dispatched_count,
                sent_by, category,
                to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at,
                to_char(retracted_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS retracted_at,
                retracted_at_is_null,
                retracted_by, retract_reason, created_by, updated_by,
                approved_by,
                to_char(approved_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS approved_at,
                approved_content_hash,
                send_back_note, send_back_by,
                to_char(send_back_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS send_back_at,
                approval_required, audience_audit,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at,
                version
         FROM "${schema}".${TABLE}
         WHERE id = $1`,
        [id.toHexString()],
      );
      const row = result.rows[0];
      if (!row) return null;
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(String(row.id)),
      };
      const put = (k: string, v: unknown) => {
        if (v !== null && v !== undefined) out[k] = v;
      };
      const putNum = (k: string, v: unknown) => {
        if (typeof v === 'string') {
          const n = Number(v);
          out[k] = Number.isSafeInteger(n) ? n : v;
        }
      };
      put('name', row.name);
      put('market', row.market);
      put('status', row.status);
      put('copy', row.copy);
      put('audience', row.audience);
      put('channels', row.channels);
      put('path', row.path);
      setMarked(
        out,
        'scheduled_at',
        row.scheduled_at as string | null,
        row.scheduled_at_is_null as boolean | null,
      );
      putNum('scheduled_recipient_count', row.scheduled_recipient_count);
      putNum(
        'schedule_actual_recipient_count',
        row.schedule_actual_recipient_count,
      );
      put('schedule_review_reason', row.schedule_review_reason);
      put('schedule_lease_token', row.schedule_lease_token);
      setMarked(
        out,
        'schedule_lease_expires_at',
        row.schedule_lease_expires_at as string | null,
        row.schedule_lease_expires_at_is_null as boolean | null,
      );
      putNum('schedule_attempts', row.schedule_attempts);
      put('send_token', row.send_token);
      setMarked(
        out,
        'send_started_at',
        row.send_started_at as string | null,
        row.send_started_at_is_null as boolean | null,
      );
      setMarked(
        out,
        'sent_at',
        row.sent_at as string | null,
        row.sent_at_is_null as boolean | null,
      );
      setMarked(
        out,
        'cancelled_at',
        row.cancelled_at as string | null,
        row.cancelled_at_is_null as boolean | null,
      );
      putNum('recipient_count', row.recipient_count);
      putNum('dispatched_count', row.dispatched_count);
      put('sent_by', row.sent_by);
      put('category', row.category);
      if (typeof row.expires_at === 'string') {
        out.expires_at = new Date(row.expires_at);
      }
      setMarked(
        out,
        'retracted_at',
        row.retracted_at as string | null,
        row.retracted_at_is_null as boolean | null,
      );
      put('retracted_by', row.retracted_by);
      put('retract_reason', row.retract_reason);
      put('created_by', row.created_by);
      put('updated_by', row.updated_by);
      put('approved_by', row.approved_by);
      if (typeof row.approved_at === 'string') {
        out.approved_at = new Date(row.approved_at);
      }
      put('approved_content_hash', row.approved_content_hash);
      if (
        row.send_back_note !== null ||
        row.send_back_by !== null ||
        row.send_back_at !== null
      ) {
        const sb: Record<string, unknown> = {};
        if (row.send_back_note !== null) sb.note = row.send_back_note;
        if (row.send_back_by !== null) sb.by = row.send_back_by;
        if (typeof row.send_back_at === 'string') {
          sb.at = new Date(row.send_back_at);
        }
        out.send_back = sb;
      }
      put('approval_required', row.approval_required);
      if (row.audience_audit !== null && row.audience_audit !== undefined) {
        out.audience_audit = reviveAudit(row.audience_audit);
      }
      if (typeof row.created_at === 'string') {
        out.createdAt = new Date(row.created_at);
      }
      if (typeof row.updated_at === 'string') {
        out.updatedAt = new Date(row.updated_at);
      }
      put('__v', row.version);
      return out;
    },
    cancel: async (id: Types.ObjectId) => {
      const res = await pool.query(
        `UPDATE "${schema}".${TABLE}
         SET status = 'cancelled',
             cancelled_at = $2::timestamptz,
             cancelled_at_is_null = NULL
         WHERE id = $1 AND status = 'sending'`,
        [id.toHexString(), new Date().toISOString()],
      );
      return res.rowCount === 1;
    },
    brokenPort: () =>
      new PostgresNotificationCampaignAdapter(pool, brokenSchema),
    referenceCreate: async (fields: Record<string, unknown>) => {
      const doc = new referenceModel(fields);
      const err = doc.validateSync();
      if (err) throw err;
      const now = new Date();
      return {
        ...(doc.toObject() as unknown as Record<string, unknown>),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
    },
    dropIndexes: async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".notification_campaigns_market_recent`,
      );
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".notification_campaigns_schedule_due`,
      );
    },
    declaredIndexNames: () =>
      NotificationCampaignSchema.indexes().map(
        ([, options]) => options?.name as string,
      ),
    indexNames: async () => {
      const res = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2`,
        [schema, TABLE],
      );
      return res.rows.map((r) =>
        r.indexname === `${TABLE}_pkey` ? '_id_' : r.indexname,
      );
    },
  };
}

describePostgres('PostgresNotificationCampaignAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('campaigns');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS name,
              (1 / 0)::text AS market,
              ''::text AS status,
              '{}'::jsonb AS copy,
              '{}'::jsonb AS audience,
              ARRAY[]::text[] AS channels,
              ''::text AS path,
              now() AS scheduled_at,
              false AS scheduled_at_is_null,
              0::numeric AS scheduled_recipient_count,
              0::bigint AS schedule_actual_recipient_count,
              ''::text AS schedule_review_reason,
              ''::text AS schedule_lease_token,
              now() AS schedule_lease_expires_at,
              false AS schedule_lease_expires_at_is_null,
              0::bigint AS schedule_attempts,
              ''::text AS send_token,
              now() AS send_started_at,
              false AS send_started_at_is_null,
              now() AS sent_at,
              false AS sent_at_is_null,
              now() AS cancelled_at,
              false AS cancelled_at_is_null,
              0::bigint AS recipient_count,
              0::bigint AS dispatched_count,
              ''::text AS sent_by,
              'service'::text AS category,
              now() AS expires_at,
              now() AS retracted_at,
              false AS retracted_at_is_null,
              ''::text AS retracted_by,
              ''::text AS retract_reason,
              ''::text AS created_by,
              ''::text AS updated_by,
              ''::text AS approved_by,
              now() AS approved_at,
              ''::text AS approved_content_hash,
              ''::text AS send_back_note,
              ''::text AS send_back_by,
              now() AS send_back_at,
              false AS approval_required,
              '{}'::jsonb AS audience_audit,
              now() AS created_at,
              now() AS updated_at,
              0::integer AS version`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeNotificationCampaignPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresNotificationCampaignAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  describe('PostgreSQL exact_decimal and *_is_null checks', () => {
    const h = () => harness(pool, schema, brokenSchema);

    beforeEach(async () => {
      await h().reset();
    });

    it('preserves exact_decimal scheduled_recipient_count past bigint', async () => {
      const id = new Types.ObjectId();
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (id, market, scheduled_recipient_count)
         VALUES ($1, 'TH', '10000000000000000001'::numeric)`,
        [id.toHexString()],
      );
      const found = await h().port().findInMarket(id, 'TH');
      expect(found?.scheduled_recipient_count).toBe('10000000000000000001');
    });

    it('keeps absent vs stored null timestamps distinct across readSendState and listMemberViewByIds', async () => {
      const absentId = new Types.ObjectId();
      const nulledId = new Types.ObjectId();
      await h().store({ _id: absentId, market: 'TH', status: 'sent' });
      await h().store({
        _id: nulledId,
        market: 'TH',
        status: 'sent',
        retracted_at: null,
      });

      const views = await h().port().listMemberViewByIds([absentId, nulledId]);
      const absentView = views.find((v) => v._id.equals(absentId));
      const nulledView = views.find((v) => v._id.equals(nulledId));
      expect(absentView && 'retracted_at' in absentView).toBe(false);
      expect(nulledView && 'retracted_at' in nulledView).toBe(true);
      expect(nulledView?.retracted_at).toBeNull();
    });

    it('audits campaign audience breakdown and cross-check count against users (ignoring disabled/anonymized/other markets)', async () => {
      await pool.query(`TRUNCATE "${schema}".users CASCADE`);
      const insertUser = async (
        id: Types.ObjectId,
        market: string,
        country: string | null,
        tier: string | null,
        extra: { disabled?: boolean; anonymizedAt?: string } = {},
      ) => {
        const hex = id.toHexString();
        await pool.query(
          `INSERT INTO "${schema}".users (
             id, id_firebase, market, country, membership_tier, disabled, anonymized_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
          [
            hex,
            `fb-${hex}`,
            market,
            country,
            tier,
            extra.disabled ?? null,
            extra.anonymizedAt ?? null,
          ],
        );
      };

      const id1 = new Types.ObjectId();
      const id2 = new Types.ObjectId();
      const id3 = new Types.ObjectId();
      await insertUser(id1, 'TH', 'TH', 'silver');
      await insertUser(id2, 'TH', 'TH', null);
      await insertUser(id3, 'TH', null, '');
      await insertUser(new Types.ObjectId(), 'TH', 'TH', 'silver', {
        disabled: true,
      });
      await insertUser(new Types.ObjectId(), 'TH', 'TH', 'silver', {
        anonymizedAt: '2026-01-01T00:00:00.000Z',
      });
      await insertUser(new Types.ObjectId(), 'VN', 'VN', 'gold');

      const campaignAllId = new Types.ObjectId();
      await h().store({
        _id: campaignAllId,
        market: 'TH',
        status: 'approved',
        audience: {},
      });
      const filteredCampaignId = new Types.ObjectId();
      await h().store({
        _id: filteredCampaignId,
        market: 'TH',
        status: 'approved',
        audience: { countries: ['th'], membership_tiers: ['silver'] },
      });

      const allReport = await h()
        .port()
        .auditAudience(campaignAllId.toHexString());
      expect(allReport).toEqual({
        audience_count: 3,
        cross_check_count: 3,
        counts_match: true,
        by_market: [{ value: 'TH', count: 3 }],
        by_country: [
          { value: '(unset)', count: 1 },
          { value: 'TH', count: 2 },
        ],
        by_membership_tier: [
          { value: '(unset)', count: 2 },
          { value: 'silver', count: 1 },
        ],
      });

      const filteredReport = await h()
        .port()
        .auditAudience(filteredCampaignId.toHexString());
      expect(filteredReport).toEqual({
        audience_count: 1,
        cross_check_count: 1,
        counts_match: true,
        by_market: [{ value: 'TH', count: 1 }],
        by_country: [{ value: 'TH', count: 1 }],
        by_membership_tier: [{ value: 'silver', count: 1 }],
      });

      await expect(h().port().auditAudience('not-an-id')).rejects.toThrow(
        /campaign-id/,
      );
      await expect(
        h().port().auditAudience(new Types.ObjectId().toHexString()),
      ).rejects.toThrow(/Campaign not found/);
      await expect(
        new PostgresNotificationCampaignAdapter(
          pool,
          brokenSchema,
        ).auditAudience(campaignAllId.toHexString()),
      ).rejects.toThrow();

      await pool.query(`TRUNCATE "${schema}".users CASCADE`);
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeNotificationCampaignPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
