import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  duplicateIn,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { pointLedgerKeyFilter } from './point-ledger-idempotency';
import {
  assertPointKey,
  PointKeyTakenError,
  PointPort,
  type NewPoint,
  type StoredPoint,
} from './point.port';
import { Point, type PointDocument } from './schemas/point.schema';

/** The name of the unique index on `idempotency_key` (`point.schema.ts`). */
const KEY_INDEX_NAME = 'uniq_point_idempotency_key';

/**
 * How the server names the index in a duplicate message:
 * `... index: uniq_point_idempotency_key dup key: { ... }`. The name is
 * matched whole, so `uniq_point_idempotency_key_v2` is another index.
 */
const KEY_INDEX_IN_MESSAGE = `index: ${KEY_INDEX_NAME} dup key`;

/** A MongoDB duplicate-key code: 11000, or 11001 from older servers. */
function isDuplicateCode(value: unknown): boolean {
  const code = (value as { code?: unknown } | null | undefined)?.code;
  return code === 11000 || code === 11001;
}

/**
 * Whether one error object is a duplicate on the key index and on no other.
 * The server's duplicate error carries `keyPattern`, the fields of the index
 * that refused the row: only `{ idempotency_key: 1 }` is the key index. When
 * a driver gives no `keyPattern`, the text names the index
 * (`... index: uniq_point_idempotency_key dup key: ...`), in `message` or, on a
 * driver `WriteError` entry, in `errmsg`. A duplicate on another index, such
 * as `_id_` or a longer name that starts the same, is not the key being taken.
 */
function isKeyIndexDuplicate(error: unknown): boolean {
  if (!isDuplicateCode(error)) return false;
  const { keyPattern, message, errmsg } = error as {
    keyPattern?: unknown;
    message?: unknown;
    errmsg?: unknown;
  };
  if (keyPattern && typeof keyPattern === 'object') {
    const fields = Object.keys(keyPattern);
    return fields.length === 1 && fields[0] === 'idempotency_key';
  }
  return [message, errmsg].some(
    (text) => typeof text === 'string' && text.includes(KEY_INDEX_IN_MESSAGE),
  );
}

/** The error itself, or the write errors a bulk error wraps. */
function keyIndexDuplicateIn(error: unknown): boolean {
  if (isKeyIndexDuplicate(error)) return true;
  const writeErrors = (error as { writeErrors?: unknown } | null | undefined)
    ?.writeErrors;
  if (writeErrors === undefined || writeErrors === null) return false;
  const list: unknown[] = Array.isArray(writeErrors)
    ? writeErrors
    : [writeErrors];
  return list.some(
    (entry) =>
      isKeyIndexDuplicate(entry) ||
      isKeyIndexDuplicate((entry as { err?: unknown } | null)?.err),
  );
}

/**
 * `PointPort` on MongoDB, the `points` collection (#6558 Draft 1). The two
 * queries are the ones the daily check-in claim sends today, call for call:
 * `findOne(pointLedgerKeyFilter(key))` read lean, in the session when a token
 * is given, and `create([row], { session })` with an array.
 */
@Injectable()
export class MongoPointAdapter extends PointPort {
  constructor(
    @InjectModel(Point.name)
    private readonly pointModel: Model<PointDocument>,
  ) {
    super();
  }

  async findByKey(
    key: string,
    tx?: TransactionToken,
  ): Promise<StoredPoint | null> {
    assertPointKey(key);
    const query = this.pointModel.findOne(pointLedgerKeyFilter(key));
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean().exec()) as StoredPoint | null;
  }

  async insert(row: NewPoint, tx: TransactionToken): Promise<StoredPoint> {
    assertPointKey(row.idempotency_key);
    try {
      const [saved] = await this.pointModel.create([row], {
        session: mongoSessionOf(tx),
      });
      return saved.toObject() as unknown as StoredPoint;
    } catch (error) {
      // The server has aborted the transaction. Poison the token so a caller
      // that swallows this error still cannot commit.
      if (keyIndexDuplicateIn(error)) {
        duplicateIn(tx, error);
        throw new PointKeyTakenError({ cause: error });
      }
      throw error;
    }
  }
}

/** The Point port, on MongoDB, for a module's providers. */
export const POINT_PORT_PROVIDER: Provider = {
  provide: PointPort,
  useClass: MongoPointAdapter,
};
