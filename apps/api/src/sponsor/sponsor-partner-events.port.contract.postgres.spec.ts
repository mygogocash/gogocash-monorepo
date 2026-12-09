import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresSponsorPartnerEventsAdapter } from './sponsor-partner-events.postgres.adapter';
import { describeSponsorPartnerEventsPortContract } from './sponsor-partner-events.port.contract';
import {
  UTC_FORMAT,
  plainJsonRecord,
  toUtcDate,
} from './sponsor-postgres.shared';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[sponsor-partner-events postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

async function createFaultViews(pool: Pool, brokenSchema: string) {
  await pool.query(
    `CREATE VIEW "${brokenSchema}".attribution_events AS
     SELECT 'x'::text AS id,
            'x'::text AS link_id,
            'activated'::text AS type,
            'x'::text AS quest_id,
            'x'::text AS mission_id,
            'x'::text AS sponsor_campaign_id,
            'x'::text AS click_id,
            'x'::text AS idempotency_key,
            'x'::text AS user_ref,
            'x'::text AS user_id_internal,
            true AS signature_valid,
            true AS billable,
            'activated'::text AS billable_reason,
            now() AS occurred_at,
            now() AS received_at,
            '{}'::jsonb AS meta_json,
            false AS sandbox,
            0::integer AS version,
            now() AS created_at,
            now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_campaigns AS
     SELECT 'x'::text AS id,
            7::numeric AS attr_window_days
     WHERE (1 / 0) = 0`,
  );
}

function harness(pool: Pool, schema: string, brokenSchema: string) {
  return {
    port: () => new PostgresSponsorPartnerEventsAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".attribution_events, "${schema}".sponsor_campaigns RESTART IDENTITY`,
      );
    },
    seedEvent: async (doc: {
      id: string;
      type: string;
      idempotencyKey: string;
      clickId?: string;
      questId: string;
      missionId: string;
      sponsorCampaignId: string;
      occurredAt: Date;
      billable?: boolean;
      billableReason?: string;
      sandbox?: boolean;
      meta?: Record<string, unknown> | null;
      userId?: string;
      linkId?: string;
      createdAt: Date;
      updatedAt: Date;
    }) => {
      await pool.query(
        `INSERT INTO "${schema}".attribution_events (
           id, type, quest_id, mission_id, sponsor_campaign_id,
           click_id, link_id, user_id_internal, idempotency_key,
           billable, billable_reason, occurred_at, received_at,
           meta_json, sandbox, version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12::timestamptz, $12::timestamptz,
           $13::jsonb, $14, 0, $15::timestamptz, $16::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          doc.type,
          doc.questId,
          doc.missionId.toLowerCase(),
          doc.sponsorCampaignId.toLowerCase(),
          doc.clickId ?? null,
          doc.linkId ? doc.linkId.toLowerCase() : null,
          doc.userId ?? null,
          doc.idempotencyKey,
          doc.billable ?? false,
          doc.billableReason ?? null,
          doc.occurredAt.toISOString(),
          doc.meta ? JSON.stringify(doc.meta) : null,
          doc.sandbox ?? false,
          doc.createdAt.toISOString(),
          doc.updatedAt.toISOString(),
        ],
      );
    },
    seedCampaign: async (doc: {
      id: string;
      attrWindowDays: number | null;
    }) => {
      const at = '2026-11-01T00:00:00.000Z';
      await pool.query(
        `INSERT INTO "${schema}".sponsor_campaigns (
           id, account_id, quest_id, month, sku, slot_fee_satang,
           cpa_type, attr_window_days, multiplier_cap, margin_worksheet_url,
           status, slot_exception_unpaid_live, version, created_at, updated_at
         ) VALUES (
           $1, $2, 'quest-a', '2026-11', 'spark', 0::numeric,
           'fixed_thb', $3::numeric, 1::numeric, 'https://example.test/margin',
           'live', false, 0, $4::timestamptz, $4::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          '6397a3000000000000000099',
          doc.attrWindowDays === null ? null : String(doc.attrWindowDays),
          at,
        ],
      );
    },
    storedEvents: async () => {
      const res = await pool.query<{
        id: string;
        type: string | null;
        quest_id: string | null;
        mission_id: string | null;
        sponsor_campaign_id: string | null;
        click_id: string | null;
        link_id: string | null;
        idempotency_key: string | null;
        user_ref: string | null;
        user_id_internal: string | null;
        signature_valid: boolean | null;
        billable: boolean | null;
        billable_reason: string | null;
        occurred_at: string | null;
        received_at: string | null;
        meta_json: unknown;
        sandbox: boolean | null;
        created_at: string | null;
        updated_at: string | null;
      }>(
        `SELECT id, type, quest_id, mission_id, sponsor_campaign_id,
                click_id, link_id, idempotency_key, user_ref, user_id_internal,
                signature_valid, billable, billable_reason,
                to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS occurred_at,
                to_char(received_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS received_at,
                meta_json, sandbox,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
         FROM "${schema}".attribution_events
         ORDER BY id ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.type !== null) out.type = row.type;
        if (row.quest_id !== null) out.quest_id = row.quest_id;
        if (row.mission_id !== null) out.mission_id = row.mission_id;
        if (row.sponsor_campaign_id !== null) {
          out.sponsor_campaign_id = row.sponsor_campaign_id;
        }
        if (row.click_id !== null) out.click_id = row.click_id;
        if (row.link_id !== null) out.link_id = row.link_id;
        if (row.idempotency_key !== null) {
          out.idempotency_key = row.idempotency_key;
        }
        if (row.user_ref !== null) out.user_ref = row.user_ref;
        if (row.user_id_internal !== null) {
          out.user_id_internal = row.user_id_internal;
        }
        if (row.signature_valid !== null) {
          out.signature_valid = row.signature_valid;
        }
        if (row.billable !== null) out.billable = row.billable;
        if (row.billable_reason !== null) {
          out.billable_reason = row.billable_reason;
        }
        if (row.occurred_at !== null) {
          out.occurred_at = toUtcDate(row.occurred_at);
        }
        if (row.received_at !== null) {
          out.received_at = toUtcDate(row.received_at);
        }
        const meta = plainJsonRecord(row.meta_json);
        if (meta !== null) out.meta_json = meta;
        if (row.sandbox !== null) out.sandbox = row.sandbox;
        if (row.created_at !== null) out.createdAt = toUtcDate(row.created_at);
        if (row.updated_at !== null) out.updatedAt = toUtcDate(row.updated_at);
        return out;
      });
    },
    brokenEvents: () =>
      new PostgresSponsorPartnerEventsAdapter(pool, brokenSchema),
    brokenCampaigns: () =>
      new PostgresSponsorPartnerEventsAdapter(pool, brokenSchema),
  };
}

describePostgres(
  'PostgresSponsorPartnerEventsAdapter on PostgreSQL (#6397)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);
      await createFaultViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeSponsorPartnerEventsPortContract('PostgreSQL', () =>
      harness(pool, schema, brokenSchema),
    );

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as PgConnection;
      expect(
        () => new PostgresSponsorPartnerEventsAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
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

      describeSponsorPartnerEventsPortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePool, schema, brokenSchema),
      );
    });
  },
);
