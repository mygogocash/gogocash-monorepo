import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { liveCompanionMongoFilter } from 'src/withdraw/withdraw-dual-payout';
import {
  WITHDRAWAL_DETAIL_FIELDS,
  WITHDRAWAL_DETAIL_ID_FIELDS,
  WithdrawalDetailPort,
  type WithdrawalCompanionRow,
  type WithdrawalDetailRow,
} from './withdrawal-detail.port';
import { PostgresWithdrawalDetailAdapter } from './withdrawal-detail.postgres.adapter';

type Stored = Record<string, unknown>;

const ID_FIELDS: ReadonlySet<string> = new Set(WITHDRAWAL_DETAIL_ID_FIELDS);

const has = (row: Stored, field: string) =>
  Object.prototype.hasOwnProperty.call(row, field);

/**
 * An id field's value with every ObjectId in it as its 24 lower-case hex
 * characters, inside arrays and plain objects too (a member stored as an
 * embedded object keeps its own `_id`). Every other value stays as stored.
 */
function idsAsText(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (Array.isArray(value)) return value.map(idsAsText);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, idsAsText(inner)]),
    );
  }
  return value;
}

/** The stored withdrawal cut to the fields the detail reads. */
function detailRow(stored: Stored): WithdrawalDetailRow {
  const row: Stored = {};
  for (const field of WITHDRAWAL_DETAIL_FIELDS) {
    if (!has(stored, field)) continue;
    row[field] = ID_FIELDS.has(field)
      ? idsAsText(stored[field])
      : stored[field];
  }
  return row as WithdrawalDetailRow;
}

/** The companion's amount, the one field its read asks for. */
function companionRow(stored: Stored): WithdrawalCompanionRow {
  return has(stored, 'amount_total')
    ? { amount_total: stored.amount_total }
    : {};
}

/**
 * #6402 Part 6: the MongoDB side of `WithdrawalDetailPort`, and the only file
 * of `admin/withdrawal-detail` that injects a model. Both reads are the ones
 * `WithdrawalDetailService` sent before the move: the same filters, the same
 * projection (none on the withdrawal, so the schema's own exclusions apply;
 * `amount_total` on the companion), the same lean reads and `.exec()`, and no
 * `maxTimeMS`, as before. The companion's parent id is an ObjectId again, as
 * the stored row handed it over: the schema declares `parent_withdraw_id` with
 * `type: Types.ObjectId`, which Mongoose reads as a Mixed path and never
 * casts, so a hex text there would match only a parent stored as text.
 */
@Injectable()
export class MongoWithdrawalDetailAdapter extends WithdrawalDetailPort {
  constructor(
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {
    super();
  }

  async findWithdrawal(id: string): Promise<WithdrawalDetailRow | null> {
    const row = await this.withdrawModel.findOne({ _id: id }).lean().exec();
    return row ? detailRow(row as unknown as Stored) : null;
  }

  async findLiveCompanion(
    parentId: string,
  ): Promise<WithdrawalCompanionRow | null> {
    const companion = await this.withdrawModel
      .findOne(liveCompanionMongoFilter(new Types.ObjectId(parentId)))
      .select('amount_total')
      .lean()
      .exec();
    return companion ? companionRow(companion as unknown as Stored) : null;
  }
}

export const WITHDRAWAL_DETAIL_PORT_PROVIDER: FactoryProvider<WithdrawalDetailPort> =
  {
    provide: WithdrawalDetailPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(Withdraw.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      withdrawModel: Model<Withdraw> | undefined,
    ): WithdrawalDetailPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresWithdrawalDetailAdapter(pool);
      }
      if (!withdrawModel) {
        throw new Error(
          'Withdraw model is missing for MongoDB withdrawal-detail port.',
        );
      }
      return new MongoWithdrawalDetailAdapter(withdrawModel);
    },
  };
