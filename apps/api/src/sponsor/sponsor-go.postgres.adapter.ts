import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  SponsorGoPort,
  type SponsorGoCampaign,
  type SponsorGoClick,
  type SponsorGoLink,
  type SponsorGoMission,
} from './sponsor-go.port';
import {
  newSponsorId,
  normalizeSponsorId,
  parseExactNumber,
  plainJsonRecord,
} from './sponsor-postgres.shared';

type LinkSqlRow = {
  id: string;
  mission_id: string | null;
  destination_kind: string | null;
  affiliate_network: string | null;
  subid_map_json: unknown;
};

type MissionSqlRow = {
  id: string;
  campaign_id: string | null;
  status: string | null;
  destination_url: string | null;
};

type CampaignSqlRow = {
  id: string;
  quest_id: string | null;
  source: string | null;
  offer_id: string | null;
  merchant_id: string | null;
  deeplink: string | null;
};

/**
 * `SponsorGoPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * migration `0035_sponsor.sql`).
 */
export class PostgresSponsorGoAdapter extends SponsorGoPort {
  private readonly db: PgQueryExecutor;
  private readonly links: PgRawSql;
  private readonly missions: PgRawSql;
  private readonly campaigns: PgRawSql;
  private readonly events: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.links = pgTable('sponsor_links', schema);
    this.missions = pgTable('sponsored_missions', schema);
    this.campaigns = pgTable('sponsor_campaigns', schema);
    this.events = pgTable('attribution_events', schema);
  }

  async findActiveLink(code: string): Promise<SponsorGoLink | null> {
    const row = await this.db.queryOne<LinkSqlRow>(
      pgSql`SELECT id, mission_id, destination_kind, affiliate_network, subid_map_json
            FROM ${this.links}
            WHERE code = ${code} AND is_active = true
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      id: row.id,
      missionId: row.mission_id ?? '',
      destinationKind: row.destination_kind ?? '',
      affiliateNetwork: row.affiliate_network ?? null,
      subidMap: plainJsonRecord(row.subid_map_json),
    };
  }

  async findMission(id: string): Promise<SponsorGoMission | null> {
    const normalized = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<MissionSqlRow>(
      pgSql`SELECT id, campaign_id, status, destination_url
            FROM ${this.missions}
            WHERE id = ${normalized}`,
    );
    if (row === null) return null;
    return {
      id: row.id,
      campaignId: row.campaign_id ?? '',
      status: row.status ?? '',
      destinationUrl: row.destination_url ?? '',
    };
  }

  async findCampaign(id: string): Promise<SponsorGoCampaign | null> {
    const normalized = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<CampaignSqlRow>(
      pgSql`SELECT id, quest_id, source,
                   offer_id::text AS offer_id,
                   merchant_id::text AS merchant_id,
                   deeplink
            FROM ${this.campaigns}
            WHERE id = ${normalized}`,
    );
    if (row === null) return null;
    return {
      id: row.id,
      questId: row.quest_id ?? '',
      source: row.source ?? null,
      offerId: parseExactNumber(row.offer_id),
      merchantId: parseExactNumber(row.merchant_id),
      deeplink: row.deeplink ?? null,
    };
  }

  async insertClick(click: SponsorGoClick): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.events} (
              id, link_id, type, quest_id, mission_id, sponsor_campaign_id,
              click_id, user_id_internal, user_ref, billable, billable_reason,
              occurred_at, received_at, sandbox, version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${normalizeSponsorId(click.linkId, 'link_id')},
              'click',
              ${click.questId},
              ${normalizeSponsorId(click.missionId, 'mission_id')},
              ${normalizeSponsorId(click.sponsorCampaignId, 'sponsor_campaign_id')},
              ${click.clickId},
              ${click.userId},
              ${click.userRef},
              false,
              'click',
              ${click.occurredAt.toISOString()}::timestamptz,
              ${click.receivedAt.toISOString()}::timestamptz,
              false,
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )`,
    );
  }
}
