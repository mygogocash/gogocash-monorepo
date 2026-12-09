import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresSponsorGoAdapter } from './sponsor-go.postgres.adapter';
import { describeSponsorGoPortContract } from './sponsor-go.port.contract';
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
  console.warn(`[sponsor-go postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

async function createFaultViews(pool: Pool, brokenSchema: string) {
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_links AS
     SELECT 'x'::text AS id,
            'x'::text AS mission_id,
            'x'::text AS code,
            'saas_redirect'::text AS destination_kind,
            'x'::text AS affiliate_network,
            '{}'::jsonb AS subid_map_json,
            true AS is_active
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsored_missions AS
     SELECT 'x'::text AS id,
            'x'::text AS campaign_id,
            'live'::text AS status,
            'x'::text AS destination_url
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".sponsor_campaigns AS
     SELECT 'x'::text AS id,
            'x'::text AS quest_id,
            'involve'::text AS source,
            1::numeric AS offer_id,
            1::numeric AS merchant_id,
            'x'::text AS deeplink
     WHERE (1 / 0) = 0`,
  );
  await pool.query(
    `CREATE VIEW "${brokenSchema}".attribution_events AS
     SELECT 'x'::text AS id,
            'x'::text AS link_id,
            'click'::text AS type,
            'x'::text AS quest_id,
            'x'::text AS mission_id,
            'x'::text AS sponsor_campaign_id,
            'x'::text AS click_id,
            'x'::text AS user_id_internal,
            'x'::text AS user_ref,
            false AS billable,
            'click'::text AS billable_reason,
            now() AS occurred_at,
            now() AS received_at,
            false AS sandbox,
            0::integer AS version,
            now() AS created_at,
            now() AS updated_at
     WHERE (1 / 0) = 0`,
  );
}

function harness(pool: Pool, schema: string, brokenSchema: string) {
  return {
    port: () => new PostgresSponsorGoAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".sponsor_links, "${schema}".sponsored_missions, "${schema}".sponsor_campaigns, "${schema}".attribution_events RESTART IDENTITY`,
      );
    },
    seedLink: async (doc: {
      id: string;
      code: string;
      missionId: string;
      active: boolean;
      destinationKind: string;
      affiliateNetwork: string | null;
      subidMap: Record<string, unknown> | null;
    }) => {
      const at = '2026-11-01T00:00:00.000Z';
      await pool.query(
        `INSERT INTO "${schema}".sponsor_links (
           id, mission_id, code, destination_kind, affiliate_network,
           subid_map_json, is_active, version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6::jsonb, $7, 0, $8::timestamptz, $8::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          doc.missionId.toLowerCase(),
          doc.code,
          doc.destinationKind,
          doc.affiliateNetwork,
          doc.subidMap === null ? null : JSON.stringify(doc.subidMap),
          doc.active,
          at,
        ],
      );
    },
    seedMission: async (doc: {
      id: string;
      campaignId: string;
      status: string;
      destinationUrl: string;
    }) => {
      const at = '2026-11-01T00:00:00.000Z';
      await pool.query(
        `INSERT INTO "${schema}".sponsored_missions (
           id, campaign_id, title_th, cta_label_th, creative_url,
           destination_url, multiplier, sponsored_badge_required, placement,
           status, version, created_at, updated_at
         ) VALUES (
           $1, $2, 'mission', 'go', 'https://cdn.example/c.webp',
           $3, 1::numeric, true, 'quest_board',
           $4, 0, $5::timestamptz, $5::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          doc.campaignId.toLowerCase(),
          doc.destinationUrl,
          doc.status,
          at,
        ],
      );
    },
    seedCampaign: async (doc: {
      id: string;
      questId: string;
      source: string | null;
      offerId: number | null;
      merchantId: number | null;
      deeplink: string | null;
    }) => {
      const at = '2026-11-01T00:00:00.000Z';
      await pool.query(
        `INSERT INTO "${schema}".sponsor_campaigns (
           id, account_id, quest_id, month, sku, slot_fee_satang,
           cpa_type, attr_window_days, multiplier_cap, margin_worksheet_url,
           status, slot_exception_unpaid_live, source, offer_id, merchant_id,
           deeplink, version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, '2026-11', 'spark', 0::numeric,
           'fixed_thb', 7::numeric, 1::numeric, 'https://example.test/margin',
           'live', false, $4, $5::numeric, $6::numeric,
           $7, 0, $8::timestamptz, $8::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          '6397a2000000000000000099',
          doc.questId,
          doc.source,
          doc.offerId === null ? null : String(doc.offerId),
          doc.merchantId === null ? null : String(doc.merchantId),
          doc.deeplink,
          at,
        ],
      );
    },
    seedClick: async (doc: {
      id: string;
      clickId: string;
      linkId: string;
      missionId: string;
      sponsorCampaignId: string;
      userId: string;
      createdAt: Date;
      updatedAt: Date;
    }) => {
      await pool.query(
        `INSERT INTO "${schema}".attribution_events (
           id, type, quest_id, mission_id, sponsor_campaign_id, link_id,
           click_id, user_id_internal, user_ref, billable, billable_reason,
           occurred_at, received_at, sandbox, version, created_at, updated_at
         ) VALUES (
           $1, 'click', 'quest-kept', $2, $3, $4,
           $5, $6, 'u:kept', false, 'click',
           $7::timestamptz, $7::timestamptz, false, 0, $7::timestamptz, $8::timestamptz
         )`,
        [
          doc.id.toLowerCase(),
          doc.missionId.toLowerCase(),
          doc.sponsorCampaignId.toLowerCase(),
          doc.linkId.toLowerCase(),
          doc.clickId,
          doc.userId,
          doc.createdAt.toISOString(),
          doc.updatedAt.toISOString(),
        ],
      );
    },
    storedEvents: async () => {
      const res = await pool.query<{
        id: string;
        link_id: string | null;
        type: string | null;
        quest_id: string | null;
        mission_id: string | null;
        sponsor_campaign_id: string | null;
        click_id: string | null;
        user_id_internal: string | null;
        user_ref: string | null;
        billable: boolean | null;
        billable_reason: string | null;
        occurred_at: string | null;
        received_at: string | null;
        meta_json: unknown;
        sandbox: boolean | null;
        created_at: string | null;
        updated_at: string | null;
      }>(
        `SELECT id, link_id, type, quest_id, mission_id, sponsor_campaign_id,
                click_id, user_id_internal, user_ref, billable, billable_reason,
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
        if (row.link_id !== null) out.link_id = row.link_id;
        if (row.type !== null) out.type = row.type;
        if (row.quest_id !== null) out.quest_id = row.quest_id;
        if (row.mission_id !== null) out.mission_id = row.mission_id;
        if (row.sponsor_campaign_id !== null) {
          out.sponsor_campaign_id = row.sponsor_campaign_id;
        }
        if (row.click_id !== null) out.click_id = row.click_id;
        if (row.user_id_internal !== null) {
          out.user_id_internal = row.user_id_internal;
        }
        if (row.user_ref !== null) out.user_ref = row.user_ref;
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
    brokenLinks: () => new PostgresSponsorGoAdapter(pool, brokenSchema),
    brokenMissions: () => new PostgresSponsorGoAdapter(pool, brokenSchema),
    brokenCampaigns: () => new PostgresSponsorGoAdapter(pool, brokenSchema),
    brokenEvents: () => new PostgresSponsorGoAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresSponsorGoAdapter on PostgreSQL (#6397)', () => {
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

  describeSponsorGoPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(() => new PostgresSponsorGoAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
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

    describeSponsorGoPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
