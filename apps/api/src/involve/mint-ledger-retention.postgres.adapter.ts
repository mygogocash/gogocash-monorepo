import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  MintLedgerRetentionPort,
  type MintLedgerDueRow,
  type MintLedgerLiveMemberRow,
  type MintLedgerOfferCardRow,
  type MintLedgerOrderRow,
  type MintLedgerOwnMintRow,
} from './mint-ledger-retention.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcExpr(col: string): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT})`;
}

function normalizeMemberIds(memberIds: readonly Types.ObjectId[]): string[] {
  const out: string[] = [];
  for (const id of memberIds) {
    const raw = String(id);
    if (OBJECT_ID_HEX.test(raw)) {
      out.push(raw.toLowerCase());
    }
  }
  return [...new Set(out)];
}

/**
 * `MintLedgerRetentionPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * reading/updating `affiliate_mint_reservations` (`0029`), `users` (`0005`),
 * `offers` (`0033`), and `conversions` (`0006`).
 */
export class PostgresMintLedgerRetentionAdapter extends MintLedgerRetentionPort {
  private readonly db: PgQueryExecutor;
  private readonly reservationsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.reservationsTable = pgTable('affiliate_mint_reservations', schema);
    this.usersTable = pgTable('users', schema);
    this.offersTable = pgTable('offers', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.db = toPgExecutor(connection);
  }

  async findDueReservations(input: {
    now: Date;
    windowEnd: Date;
    limit: number;
  }): Promise<MintLedgerDueRow[]> {
    if (input.limit <= 0) return [];
    const nowIso = input.now.toISOString();
    const windowEndIso = input.windowEnd.toISOString();
    const rows = await this.db.query<{
      id: string;
      user_id: string | null;
      offer_id: string | null;
      created_at: string | null;
      expires_at: string | null;
    }>(pgSql`
      SELECT id,
             CASE WHEN user_id_kind = 'value' THEN user_id ELSE NULL END AS user_id,
             CASE WHEN offer_id_kind = 'value' THEN offer_id::text ELSE NULL END AS offer_id,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
             to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at
      FROM ${this.reservationsTable}
      WHERE status = 'committed'
        AND expires_at > ${nowIso}::timestamptz
        AND expires_at <= ${windowEndIso}::timestamptz
      ORDER BY expires_at ASC
      LIMIT ${input.limit}
    `);

    return rows.map((row) => ({
      _id: row.id,
      user_id:
        row.user_id !== null && OBJECT_ID_HEX.test(row.user_id)
          ? new Types.ObjectId(row.user_id)
          : (row.user_id as unknown as Types.ObjectId),
      offer_id:
        row.offer_id !== null
          ? Number(row.offer_id)
          : (undefined as unknown as number),
      created_at:
        row.created_at !== null
          ? new Date(row.created_at)
          : (undefined as unknown as Date),
      expires_at:
        row.expires_at !== null
          ? new Date(row.expires_at)
          : (undefined as unknown as Date),
    }));
  }

  async findLiveMembers(
    memberIds: readonly Types.ObjectId[],
  ): Promise<MintLedgerLiveMemberRow[]> {
    const ids = normalizeMemberIds(memberIds);
    if (ids.length === 0) return [];
    const rows = await this.db.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE id = ANY(${ids}::text[])
        AND anonymized_at IS NULL
        AND deletion_requested_at IS NULL
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
    }));
  }

  async findInvolveOfferCards(
    offerIds: readonly number[],
  ): Promise<MintLedgerOfferCardRow[]> {
    const cleanIds = offerIds.filter((id) => Number.isSafeInteger(id));
    if (cleanIds.length === 0) return [];
    const rows = await this.db.query<{
      offer_id: string | null;
      merchant_id: string | null;
      provider_offer_id: string | null;
      provider_merchant_id: string | null;
    }>(pgSql`
      SELECT offer_id::text AS offer_id,
             merchant_id::text AS merchant_id,
             provider_offer_id::text AS provider_offer_id,
             provider_merchant_id::text AS provider_merchant_id
      FROM ${this.offersTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND offer_id = ANY(${cleanIds.map(String)}::bigint[])
    `);
    return rows.map((row) => {
      const card: Record<string, unknown> = {};
      if (row.offer_id !== null) card.offer_id = Number(row.offer_id);
      if (row.merchant_id !== null) card.merchant_id = Number(row.merchant_id);
      if (row.provider_offer_id !== null) {
        card.provider_offer_id = Number(row.provider_offer_id);
      }
      if (row.provider_merchant_id !== null) {
        card.provider_merchant_id = Number(row.provider_merchant_id);
      }
      return card as unknown as MintLedgerOfferCardRow;
    });
  }

  async findOrdersForRetention(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
    excludedSources: readonly string[];
    earliestMadeAt: Date;
    orderLimit: number;
  }): Promise<MintLedgerOrderRow[]> {
    const memberIds = normalizeMemberIds(input.memberIds);
    const offerIds = input.offerIds.filter((id) => Number.isSafeInteger(id));
    if (
      memberIds.length === 0 ||
      offerIds.length === 0 ||
      input.orderLimit <= 0
    ) {
      return [];
    }
    const earliestIso = input.earliestMadeAt.toISOString();
    const sourceFilter =
      input.excludedSources.length > 0
        ? pgSql`AND (source IS NULL OR NOT (source = ANY(${[...input.excludedSources]}::text[])))`
        : pgSql``;

    const rows = await this.db.query<{
      user_id: string | null;
      offer_id: string;
      merchant_id: string;
      conversion_status: string;
      datetime_conversion: string;
      lifecycle_occurred_at: string | null;
      updated_at: string | null;
    }>(pgSql`
      SELECT user_id,
             offer_id::text AS offer_id,
             merchant_id::text AS merchant_id,
             conversion_status,
             ${pgRaw(utcExpr('datetime_conversion'))} AS datetime_conversion,
             ${pgRaw(utcExpr('lifecycle_occurred_at'))} AS lifecycle_occurred_at,
             ${pgRaw(utcExpr('updated_at'))} AS updated_at
      FROM ${this.conversionsTable}
      WHERE user_id = ANY(${memberIds}::text[])
        AND offer_id = ANY(${offerIds.map(String)}::bigint[])
        ${sourceFilter}
        AND datetime_conversion >= ${earliestIso}::timestamptz
      ORDER BY datetime_conversion DESC, id DESC
      LIMIT ${input.orderLimit}
    `);

    return rows.map((row) => ({
      user_id:
        row.user_id !== null && OBJECT_ID_HEX.test(row.user_id)
          ? new Types.ObjectId(row.user_id)
          : row.user_id,
      offer_id: Number(row.offer_id),
      merchant_id: Number(row.merchant_id),
      conversion_status: row.conversion_status,
      datetime_conversion: new Date(row.datetime_conversion),
      ...(row.lifecycle_occurred_at !== null
        ? { lifecycle_occurred_at: new Date(row.lifecycle_occurred_at) }
        : {}),
      ...(row.updated_at !== null
        ? { updatedAt: new Date(row.updated_at) }
        : {}),
    })) as unknown as MintLedgerOrderRow[];
  }

  async findOwnCommittedMints(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
  }): Promise<MintLedgerOwnMintRow[]> {
    const memberIds = normalizeMemberIds(input.memberIds);
    const offerIds = input.offerIds.filter((id) => Number.isFinite(id));
    if (memberIds.length === 0 || offerIds.length === 0) return [];

    const rows = await this.db.query<{
      user_id: string | null;
      offer_id: string | null;
      merchant_id: string | null;
      created_at: string | null;
    }>(pgSql`
      SELECT user_id,
             offer_id::text AS offer_id,
             CASE WHEN merchant_id_kind = 'value' THEN merchant_id::text ELSE NULL END AS merchant_id,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
      FROM ${this.reservationsTable}
      WHERE status = 'committed'
        AND user_id_kind = 'value'
        AND user_id = ANY(${memberIds}::text[])
        AND offer_id_kind = 'value'
        AND offer_id = ANY(${offerIds.map(String)}::numeric[])
    `);

    return rows.map((row) => ({
      user_id:
        row.user_id !== null && OBJECT_ID_HEX.test(row.user_id)
          ? new Types.ObjectId(row.user_id)
          : row.user_id,
      offer_id: row.offer_id !== null ? Number(row.offer_id) : undefined,
      merchant_id:
        row.merchant_id !== null ? Number(row.merchant_id) : undefined,
      created_at:
        row.created_at !== null ? new Date(row.created_at) : undefined,
    })) as unknown as MintLedgerOwnMintRow[];
  }

  async extendReservationExpiry(
    reservationId: string,
    expiresAt: Date,
  ): Promise<void> {
    const expiresAtIso = expiresAt.toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.reservationsTable}
      SET expires_at = GREATEST(expires_at, ${expiresAtIso}::timestamptz)
      WHERE id = ${reservationId}
        AND status = 'committed'
        AND expires_at > now()
    `);
  }
}
