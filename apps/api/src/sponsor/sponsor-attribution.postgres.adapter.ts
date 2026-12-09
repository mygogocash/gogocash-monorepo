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
  SponsorAttributionPort,
  type AttributionCampaignMatch,
  type AttributionClickRow,
  type AttributionUpsertResult,
  type AttributionWriteFields,
  type ConfirmTouch,
} from './sponsor-attribution.port';
import {
  UTC_FORMAT,
  newSponsorId,
  normalizeSponsorId,
  parseExactNumber,
  toUtcDate,
} from './sponsor-postgres.shared';

const CONFIRM_UNIQUE_INDEX = 'uniq_attribution_conversion_confirm';

type ClickSqlRow = {
  link_id: string | null;
  click_id: string | null;
  quest_id: string | null;
  mission_id: string | null;
  sponsor_campaign_id: string | null;
  occurred_at: string;
};

type CampaignMatchSqlRow = {
  attr_window_days: string | null;
  offer_id: string | null;
  merchant_id: string | null;
};

/**
 * `SponsorAttributionPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * migration `0035_sponsor.sql`).
 */
export class PostgresSponsorAttributionAdapter extends SponsorAttributionPort {
  private readonly db: PgQueryExecutor;
  private readonly events: PgRawSql;
  private readonly campaigns: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.events = pgTable('attribution_events', schema);
    this.campaigns = pgTable('sponsor_campaigns', schema);
  }

  async findLastClick(
    userId: string,
    occurredAt: Date,
  ): Promise<AttributionClickRow | null> {
    const row = await this.db.queryOne<ClickSqlRow>(
      pgSql`SELECT link_id, click_id, quest_id, mission_id, sponsor_campaign_id,
                   to_char(occurred_at AT TIME ZONE 'UTC', ${pgRaw(`'${UTC_FORMAT}'`)}) AS occurred_at
            FROM ${this.events}
            WHERE type = 'click'
              AND user_id_internal = ${userId}
              AND billable_reason = 'click'
              AND occurred_at <= ${occurredAt.toISOString()}::timestamptz
            ORDER BY occurred_at DESC
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      linkId: row.link_id ?? null,
      clickId: row.click_id ?? null,
      questId: row.quest_id ?? '',
      missionId: row.mission_id ?? '',
      sponsorCampaignId: row.sponsor_campaign_id ?? '',
      occurredAt: toUtcDate(row.occurred_at),
    };
  }

  async findCampaignMatch(
    campaignId: string,
  ): Promise<AttributionCampaignMatch | null> {
    const id = normalizeSponsorId(campaignId, 'campaignId');
    const row = await this.db.queryOne<CampaignMatchSqlRow>(
      pgSql`SELECT attr_window_days::text AS attr_window_days,
                   offer_id::text AS offer_id,
                   merchant_id::text AS merchant_id
            FROM ${this.campaigns}
            WHERE id = ${id}`,
    );
    if (row === null) return null;
    return {
      attrWindowDays: parseExactNumber(row.attr_window_days),
      offerId: parseExactNumber(row.offer_id),
      merchantId: parseExactNumber(row.merchant_id),
    };
  }

  async upsertConfirm(
    fields: AttributionWriteFields,
    touch: ConfirmTouch,
  ): Promise<AttributionUpsertResult> {
    const now = new Date().toISOString();
    const touched = await this.db.queryOne<{ id: string }>(
      touch.billable
        ? pgSql`UPDATE ${this.events}
                SET billable = true,
                    billable_reason = 'confirmed',
                    occurred_at = ${touch.occurredAt.toISOString()}::timestamptz,
                    received_at = ${touch.receivedAt.toISOString()}::timestamptz,
                    updated_at = ${now}::timestamptz
                WHERE type = 'confirm'
                  AND conversion_id = ${fields.conversionId}
                RETURNING id`
        : pgSql`UPDATE ${this.events}
                SET occurred_at = ${touch.occurredAt.toISOString()}::timestamptz,
                    received_at = ${touch.receivedAt.toISOString()}::timestamptz,
                    updated_at = ${now}::timestamptz
                WHERE type = 'confirm'
                  AND conversion_id = ${fields.conversionId}
                RETURNING id`,
    );
    if (touched !== null) return 'stored';

    const billable = touch.billable ? true : fields.billable;
    const billableReason = touch.billable ? 'confirmed' : fields.billableReason;
    const gmvValue =
      fields.gmvSatang !== null ? String(fields.gmvSatang) : null;
    const gmvKind = fields.gmvSatang !== null ? 'number' : null;
    const linkId = fields.linkId
      ? normalizeSponsorId(fields.linkId, 'link_id')
      : null;
    const missionId = normalizeSponsorId(fields.missionId, 'mission_id');
    const campaignId = normalizeSponsorId(
      fields.sponsorCampaignId,
      'sponsor_campaign_id',
    );

    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.events} (
                id, type, conversion_id, billable, billable_reason,
                occurred_at, received_at, user_id_internal, sandbox,
                link_id, click_id, quest_id, mission_id, sponsor_campaign_id,
                gmv_satang, gmv_satang_text, gmv_satang_kind,
                version, created_at, updated_at
              ) VALUES (
                ${newSponsorId()},
                'confirm',
                ${fields.conversionId},
                ${billable},
                ${billableReason},
                ${touch.occurredAt.toISOString()}::timestamptz,
                ${touch.receivedAt.toISOString()}::timestamptz,
                ${fields.userId},
                false,
                ${linkId},
                ${fields.clickId ?? null},
                ${fields.questId},
                ${missionId},
                ${campaignId},
                ${gmvValue}::numeric,
                ${null},
                ${gmvKind},
                0,
                ${now}::timestamptz,
                ${now}::timestamptz
              )`,
      );
      return 'stored';
    } catch (error) {
      if (
        sqlStateOf(error) === '23505' &&
        uniqueViolationName(error) === CONFIRM_UNIQUE_INDEX
      ) {
        return 'raced';
      }
      throw error;
    }
  }

  async patchConfirm(conversionId: string, touch: ConfirmTouch): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.events}
            SET billable = true,
                billable_reason = 'confirmed',
                occurred_at = ${touch.occurredAt.toISOString()}::timestamptz,
                received_at = ${touch.receivedAt.toISOString()}::timestamptz,
                updated_at = ${now}::timestamptz
            WHERE type = 'confirm'
              AND conversion_id = ${conversionId}`,
    );
  }

  async upsertOpen(fields: AttributionWriteFields): Promise<void> {
    const now = new Date().toISOString();
    const gmvValue =
      fields.gmvSatang !== null ? String(fields.gmvSatang) : null;
    const gmvKind = fields.gmvSatang !== null ? 'number' : null;
    const linkId = fields.linkId
      ? normalizeSponsorId(fields.linkId, 'link_id')
      : null;
    const missionId = normalizeSponsorId(fields.missionId, 'mission_id');
    const campaignId = normalizeSponsorId(
      fields.sponsorCampaignId,
      'sponsor_campaign_id',
    );

    const updated = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.events}
            SET billable = false,
                billable_reason = ${fields.billableReason},
                occurred_at = ${fields.occurredAt.toISOString()}::timestamptz,
                received_at = ${fields.receivedAt.toISOString()}::timestamptz,
                user_id_internal = ${fields.userId},
                sandbox = false,
                link_id = ${linkId},
                click_id = ${fields.clickId ?? null},
                quest_id = ${fields.questId},
                mission_id = ${missionId},
                sponsor_campaign_id = ${campaignId},
                gmv_satang = ${gmvValue}::numeric,
                gmv_satang_text = ${null},
                gmv_satang_kind = ${gmvKind},
                updated_at = ${now}::timestamptz
            WHERE type = ${fields.type}
              AND conversion_id = ${fields.conversionId}
            RETURNING id`,
    );
    if (updated !== null) return;

    await this.db.execute(
      pgSql`INSERT INTO ${this.events} (
              id, type, conversion_id, billable, billable_reason,
              occurred_at, received_at, user_id_internal, sandbox,
              link_id, click_id, quest_id, mission_id, sponsor_campaign_id,
              gmv_satang, gmv_satang_text, gmv_satang_kind,
              version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${fields.type},
              ${fields.conversionId},
              false,
              ${fields.billableReason},
              ${fields.occurredAt.toISOString()}::timestamptz,
              ${fields.receivedAt.toISOString()}::timestamptz,
              ${fields.userId},
              false,
              ${linkId},
              ${fields.clickId ?? null},
              ${fields.questId},
              ${missionId},
              ${campaignId},
              ${gmvValue}::numeric,
              ${null},
              ${gmvKind},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )`,
    );
  }
}
