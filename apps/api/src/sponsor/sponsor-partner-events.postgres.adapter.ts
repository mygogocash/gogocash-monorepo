import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';

import {
  SponsorPartnerEventsPort,
  type PartnerClickJoin,
  type PartnerClickQuery,
  type PartnerEventInsert,
  type PartnerEventSnapshot,
  type PartnerInsertResult,
} from './sponsor-partner-events.port';
import {
  UTC_FORMAT,
  newSponsorId,
  normalizeSponsorId,
  parseExactNumber,
  plainJsonRecord,
  toUtcDate,
} from './sponsor-postgres.shared';

const SAAS_IDEMPOTENCY_INDEX = 'uniq_attribution_saas_idempotency';

type IdempotencySqlRow = {
  id: string;
  billable: boolean | null;
  billable_reason: string | null;
  sandbox: boolean | null;
  meta_json: unknown;
};

type ClickSqlRow = {
  link_id: string | null;
  user_id_internal: string | null;
  occurred_at: string;
};

type CampaignWindowSqlRow = {
  attr_window_days: string | null;
};

/**
 * `SponsorPartnerEventsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * migration `0035_sponsor.sql`).
 */
export class PostgresSponsorPartnerEventsAdapter extends SponsorPartnerEventsPort {
  private readonly db: PgQueryExecutor;
  private readonly events: PgRawSql;
  private readonly campaigns: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.events = pgTable('attribution_events', schema);
    this.campaigns = pgTable('sponsor_campaigns', schema);
  }

  async findByIdempotency(
    idempotencyKey: string,
  ): Promise<PartnerEventSnapshot | null> {
    const row = await this.db.queryOne<IdempotencySqlRow>(
      pgSql`SELECT id, billable, billable_reason, sandbox, meta_json
            FROM ${this.events}
            WHERE type IN ('trial_started', 'activated', 'paid_converted')
              AND idempotency_key IS NOT NULL
              AND idempotency_key = ${idempotencyKey}
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      id: row.id,
      billable: row.billable === true,
      billableReason: row.billable_reason ?? null,
      sandbox: row.sandbox === true,
      meta: plainJsonRecord(row.meta_json),
    };
  }

  async findClick(query: PartnerClickQuery): Promise<PartnerClickJoin | null> {
    const missionId = normalizeSponsorId(query.missionId, 'mission_id');
    const campaignId = normalizeSponsorId(
      query.campaignId,
      'sponsor_campaign_id',
    );
    const row = await this.db.queryOne<ClickSqlRow>(
      pgSql`SELECT link_id, user_id_internal,
                   to_char(occurred_at AT TIME ZONE 'UTC', ${pgRaw(`'${UTC_FORMAT}'`)}) AS occurred_at
            FROM ${this.events}
            WHERE type = 'click'
              AND click_id = ${query.clickId}
              AND quest_id = ${query.questId}
              AND mission_id = ${missionId}
              AND sponsor_campaign_id = ${campaignId}
              AND occurred_at <= ${query.occurredAt.toISOString()}::timestamptz
            ORDER BY occurred_at DESC
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      linkId: row.link_id ?? null,
      userId: row.user_id_internal ?? null,
      occurredAt: toUtcDate(row.occurred_at),
    };
  }

  async findAttrWindowDays(campaignId: string): Promise<number | null> {
    const id = normalizeSponsorId(campaignId, 'campaignId');
    const row = await this.db.queryOne<CampaignWindowSqlRow>(
      pgSql`SELECT attr_window_days::text AS attr_window_days
            FROM ${this.campaigns}
            WHERE id = ${id}`,
    );
    if (row === null) return null;
    return parseExactNumber(row.attr_window_days);
  }

  async insertEvent(event: PartnerEventInsert): Promise<PartnerInsertResult> {
    const id = newSponsorId();
    const now = new Date().toISOString();
    const missionId = normalizeSponsorId(event.missionId, 'mission_id');
    const campaignId = normalizeSponsorId(
      event.sponsorCampaignId,
      'sponsor_campaign_id',
    );
    const linkId = event.linkId
      ? normalizeSponsorId(event.linkId, 'link_id')
      : null;

    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.events} (
                id, type, quest_id, mission_id, sponsor_campaign_id,
                click_id, link_id, idempotency_key, user_ref, user_id_internal,
                signature_valid, billable, billable_reason,
                occurred_at, received_at, meta_json, sandbox,
                version, created_at, updated_at
              ) VALUES (
                ${id},
                ${event.type},
                ${event.questId},
                ${missionId},
                ${campaignId},
                ${event.clickId ? event.clickId : null},
                ${linkId},
                ${event.idempotencyKey},
                ${event.userRef ? event.userRef : null},
                ${event.userId ? event.userId : null},
                true,
                ${event.billable},
                ${event.billableReason},
                ${event.occurredAt.toISOString()}::timestamptz,
                ${event.receivedAt.toISOString()}::timestamptz,
                ${JSON.stringify(event.meta)}::jsonb,
                ${event.sandbox},
                0,
                ${now}::timestamptz,
                ${now}::timestamptz
              )`,
      );
      return { id };
    } catch (error) {
      if (
        sqlStateOf(error) === '23505' &&
        uniqueViolationName(error) === SAAS_IDEMPOTENCY_INDEX
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }
}
