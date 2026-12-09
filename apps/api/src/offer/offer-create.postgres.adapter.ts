import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  OfferCreatePort,
  type NewOfferFields,
  type StoredOfferRow,
} from './offer-create.port';
import {
  asOfferHexId,
  buildOfferInsertSqlParts,
  decodeOfferRow,
  OFFER_SELECT_COLUMNS,
} from './offer-create.postgres.codec';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

function duplicateInTx(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const direct = pgDirectDuplicateIn(tx, cause);
  return postgresDuplicateIn(tx, cause) ?? direct;
}

/**
 * `OfferCreatePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `offers` (`0033_offers.sql` + `0055`/`0056` markers).
 */
@Injectable()
export class PostgresOfferCreateAdapter extends OfferCreatePort {
  private readonly poolDb: PgQueryExecutor;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.poolDb = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
  }

  async create(
    fields: NewOfferFields,
    tx: TransactionToken | null,
  ): Promise<StoredOfferRow> {
    const db = tx ? postgresExecutorOf(tx) : this.poolDb;
    const nowIso = new Date().toISOString();
    const id =
      fields._id !== undefined && fields._id !== null
        ? asOfferHexId(fields._id)
        : new Types.ObjectId().toHexString();

    const { columns, params } = buildOfferInsertSqlParts(fields, id, nowIso);

    try {
      const inserted = await db.queryOne<Record<string, unknown>>(pgSql`
        INSERT INTO ${this.offersTable} (${pgJoin(columns, ', ')})
        VALUES (${pgJoin(params, ', ')})
        RETURNING ${OFFER_SELECT_COLUMNS}
      `);
      if (!inserted) {
        throw new Error('Offer insert did not return a row.');
      }
      return decodeOfferRow(inserted, true);
    } catch (error) {
      if (
        tx !== null &&
        (isPgUniqueViolation(error) || isPostgresUniqueViolation(error))
      ) {
        throw duplicateInTx(tx, error);
      }
      throw error;
    }
  }

  async committedOffer(offerId: string): Promise<StoredOfferRow | null> {
    if (!OBJECT_ID_HEX.test(offerId)) {
      throw new Error(`Invalid offerId: ${offerId}`);
    }
    const row = await this.poolDb.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${OFFER_SELECT_COLUMNS}
      FROM ${this.offersTable}
      WHERE id = ${offerId.toLowerCase()}
      LIMIT 1
    `);
    return row ? decodeOfferRow(row, true) : null;
  }
}
