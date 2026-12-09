import { Injectable } from '@nestjs/common';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  PartnerArchiveReadPort,
  type PartnerArchiveMonthRead,
} from './partner-archive-read.port';
import {
  archiveMonthBounds,
  PARTNER_REREAD_ARCHIVE_ROW_LIMIT,
  toArchiveRows,
} from './partner-reread-archive';

type ConversionArchiveRow = {
  id: string;
  user_id: string | null;
  conversion_status: string | null;
  source: string | null;
  datetime_conversion: Date | null;
  conversion_id: string | number | null;
  offer_id: string | number | null;
  currency: string | null;
  sale_amount: string | number | null;
  payout: string | number | null;
};

type TapArchiveRow = {
  id: string;
  user_id: string | null;
  partner: string | null;
  result: string | null;
  occurred_at: Date | null;
};

type ClaimArchiveRow = {
  id: string;
  user_id: string | null;
  status: string | null;
  purchase_date: Date | null;
  purchase_date_legacy: string | null;
};

function finiteNum(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * `PartnerArchiveReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`).
 */
@Injectable()
export class PostgresPartnerArchiveReadAdapter extends PartnerArchiveReadPort {
  private readonly db: PgQueryExecutor;
  private readonly conversions: PgRawSql;
  private readonly trackingTaps: PgRawSql;
  private readonly missionOrders: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.conversions = pgTable('conversions', schema);
    this.trackingTaps = pgTable('tracking_taps', schema);
    this.missionOrders = pgTable('mission_orders', schema);
  }

  async readMonth(
    month: string,
    limit: number = PARTNER_REREAD_ARCHIVE_ROW_LIMIT,
  ): Promise<PartnerArchiveMonthRead> {
    const { start, endExclusive, startDate } = archiveMonthBounds(month);
    const nextMonthDate = endExclusive.toISOString().slice(0, 10);
    const fetchLimit = limit + 1;

    const [conversionRows, tapRows, claimRows] = await Promise.all([
      this.db.query<ConversionArchiveRow>(
        pgSql`
          SELECT
            id,
            user_id,
            conversion_status,
            source,
            datetime_conversion,
            conversion_id,
            offer_id,
            currency,
            sale_amount,
            payout
          FROM ${this.conversions}
          WHERE datetime_conversion >= ${start}
            AND datetime_conversion < ${endExclusive}
          ORDER BY id ASC
          LIMIT ${fetchLimit}
        `,
      ),
      this.db.query<TapArchiveRow>(
        pgSql`
          SELECT id, user_id, partner, result, occurred_at
          FROM ${this.trackingTaps}
          WHERE occurred_at >= ${start}
            AND occurred_at < ${endExclusive}
          ORDER BY id ASC
          LIMIT ${fetchLimit}
        `,
      ),
      this.db.query<ClaimArchiveRow>(
        pgSql`
          SELECT id, user_id, status, purchase_date, purchase_date_legacy
          FROM ${this.missionOrders}
          WHERE (
            purchase_date >= ${start}
            AND purchase_date < ${endExclusive}
          ) OR (
            purchase_date IS NULL
            AND (purchase_date_kind IS NULL OR purchase_date_kind = 'null')
            AND purchase_date_legacy >= ${startDate}
            AND purchase_date_legacy < ${nextMonthDate}
          )
          ORDER BY id ASC
          LIMIT ${fetchLimit}
        `,
      ),
    ]);

    const conversions = conversionRows.map((row) => ({
      _id: row.id,
      user_id: row.user_id,
      conversion_status: row.conversion_status,
      source: row.source,
      datetime_conversion: row.datetime_conversion,
      conversion_id: finiteNum(row.conversion_id),
      offer_id: finiteNum(row.offer_id),
      currency: row.currency,
      sale_amount: finiteNum(row.sale_amount),
      payout: finiteNum(row.payout),
    }));
    const taps = tapRows.map((row) => ({
      _id: row.id,
      user_id: row.user_id,
      partner: row.partner,
      result: row.result,
      occurred_at: row.occurred_at,
    }));
    const claims = claimRows.map((row) => ({
      _id: row.id,
      user_id: row.user_id,
      status: row.status,
      purchase_date: row.purchase_date,
      purchaseDate: row.purchase_date_legacy,
    }));

    const tooMany = [
      conversions.length > limit ? 'conversions' : null,
      taps.length > limit ? 'tracking_taps' : null,
      claims.length > limit ? 'missionorders' : null,
    ].filter((name): name is string => name !== null);

    return {
      rows: toArchiveRows(month, { conversions, taps, claims }),
      found: {
        conversions: conversions.length,
        taps: taps.length,
        claims: claims.length,
      },
      tooMany,
    };
  }
}
