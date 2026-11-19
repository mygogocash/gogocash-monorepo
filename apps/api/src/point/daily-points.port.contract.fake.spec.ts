import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoDailyPointsAdapter } from './daily-points.mongo.adapter';
import { describeDailyPointsPortContract } from './daily-points.port.contract';

/**
 * The daily points port contract on an in-memory fake (#6403 Part 2b-1). CI
 * runs this file. `daily-points.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The fake is of the five models the adapter takes, so the real adapter runs
 * over it, and so do the three helpers it hands its models to (the purchase
 * writer, the referral bonus hook and the offer cap index). It is the fake of
 * the tasks module's purchase points (`tasks.port.contract.fake.spec.ts`,
 * #6401 Part 10b) without the models only that port reads, plus the native
 * database a Mongoose model carries (`model.db.db`), on the conversions model
 * only, where the referral bonus hook writes the inviter's payout record
 * (`payout-record-dual-write.ts`): its `conversions` and `payout_records`
 * collections, with the unique origin index once the harness builds it.
 *
 * It does not cast a filter: an ObjectId matches only an equal ObjectId and a
 * string only an equal string. The casts it makes are Mongoose's for the
 * `_id` path of every schema: `findById` takes a hex text for an ObjectId, and
 * so does a model filter's `_id`, alone or in an `$in`, `$nin`, `$ne` or `$eq`
 * (#6403 Part 2b-2: the bonus sweep names the purchases it tried by their ids
 * as text). The native database is not cast, as the driver casts nothing. It
 * honours exactly what the adapter and those helpers ask of it and no more:
 * the filter (read by the shared `mongoFilterMatches`, which throws on an
 * operator it does not know), a selection that names its keys or lists them
 * in a string, a `limit` and a `sort` on dates, numbers, ids and text, `lean`,
 * `countDocuments`, and an update made of `$set`, `$setOnInsert`, `$min` and
 * `$inc`, applied to the first row that matches, or inserted on an upsert.
 * Rows come back in the order they were stored, as a collection with no index
 * returns them, unless a sort says otherwise, and each read hands out copies,
 * so a later write never changes a row a caller already holds. It keeps no
 * update stamp.
 *
 * #6403 Part 2b-2: the settle step runs over it too (its reads, its
 * compare-and-sets and the payout record), and so does the bonus sweep. The
 * clawback does not: it reads through aggregation pipelines (a `$lookup` with
 * `$expr`) that this fake does not run, so the contract's clawback cases run
 * on MongoDB only (`daily-points.port.contract.mongo.spec.ts`), and here the
 * adapter's clawback hand-off is pinned by `daily-points.mongo.adapter.spec.ts`.
 */

const STORE_DOWN = 'database unavailable';
const PAYOUT_RECORDS = 'payout_records';
const PAYOUT_RECORD_ORIGIN_INDEX = {
  name: 'uniq_payout_record_origin',
  key: { origin_collection: 1, origin_id: 1 },
  unique: true,
};

type Row = Record<string, unknown>;

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Types.Decimal128) return value;
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') {
    const copy: Row = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = copyValue(item);
    }
    return copy;
  }
  return value;
}

const copyRow = (row: Row): Row => copyValue(row) as Row;

/** A hex text as the store's id; any other value as it is. */
function storedId(value: unknown): unknown {
  return typeof value === 'string' && /^[0-9a-f]{24}$/.test(value)
    ? new Types.ObjectId(value)
    : value;
}

/** The row as the store keeps it, with the listed fields stored as ObjectIds. */
function stored(row: Row, idFields: readonly string[]): Row {
  const copy = copyRow(row);
  if (copy._id === undefined) copy._id = new Types.ObjectId();
  for (const field of ['_id', ...idFields]) {
    copy[field] = storedId(copy[field]);
  }
  return copy;
}

/**
 * MongoDB orders two strings by their bytes; the shared matcher orders only
 * dates and numbers, and reads a string bound as no match. The purchase scan
 * sends one string bound, `legacy_point_payout_key: { $type: 'string', $gt:
 * '' }`, which on a string means "not empty". So the fake reads `$gt: ''`
 * beside `$type: 'string'` as `$ne: ''`, and throws on any other string bound.
 */
function withStringBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withStringBounds);
  if (
    value === null ||
    typeof value !== 'object' ||
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Types.ObjectId
  ) {
    return value;
  }
  const out: Row = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = withStringBounds(item);
  }
  for (const bound of ['$gt', '$gte', '$lt', '$lte']) {
    if (typeof out[bound] !== 'string') continue;
    if (bound !== '$gt' || out[bound] !== '' || out.$type !== 'string') {
      throw new Error(
        "the fake reads no string bound but $gt: '' beside $type: 'string'",
      );
    }
    delete out.$gt;
    out.$ne = '';
  }
  return out;
}

const matches = (row: Row, filter: Row | undefined): boolean =>
  mongoFilterMatches(row, (withStringBounds(filter ?? {}) as Row) ?? {});

/**
 * What MongoDB returns for a selection: the named keys, and `_id` unless it
 * is 0. A string lists the keys, separated by spaces.
 */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined || projection === null) return row;
  const spec: Record<string, unknown> =
    typeof projection === 'string'
      ? Object.fromEntries(
          projection
            .split(/\s+/)
            .filter(Boolean)
            .map((key) => [key, 1]),
        )
      : typeof projection === 'object'
        ? (projection as Record<string, unknown>)
        : (() => {
            throw new Error('the fake reads only an object or text selection');
          })();
  const included = Object.entries(spec)
    .filter(([key, value]) => value === 1 && key !== '_id')
    .map(([key]) => key);
  if (included.length === 0 && spec._id !== 1) {
    throw new Error('the fake reads only a selection that names its keys');
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const key of included) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/** A promise-like that runs on `then` or `exec`, as a query does. */
function thenable(run: () => Promise<unknown>): Record<string, unknown> {
  return {
    exec: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      run().catch(onRejected),
  };
}

/** A query whose `lean` returns the same query. */
function leanQuery(run: () => Promise<unknown>): Record<string, unknown> {
  const query = thenable(run);
  query.lean = () => query;
  return query;
}

/**
 * What a hydrated read hands back: a copy of the row, with `toObject` on its
 * prototype, as a document has. `toObject` answers a plain copy.
 */
function documentOf(row: Row): Row {
  const snapshot = copyRow(row);
  const document = Object.create({
    toObject: () => copyRow(snapshot),
  }) as Row;
  return Object.assign(document, copyRow(snapshot));
}

/** A query that answers a document, or a plain row once `lean` is called. */
function documentQuery(find: () => Row | undefined): Record<string, unknown> {
  let lean = false;
  const query = thenable(async () => {
    const found = find();
    if (!found) return null;
    return lean ? copyRow(found) : documentOf(found);
  });
  query.lean = () => {
    lean = true;
    return query;
  };
  return query;
}

/** A filter's `_id` as Mongoose casts it by the schema: hex text to an ObjectId. */
function castIdOperand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(storedId);
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp)
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([operator, operand]) => {
        // The shared matcher orders only dates and numbers: a range on an id
        // would match nothing, so it is refused rather than read as empty.
        if (['$gt', '$gte', '$lt', '$lte'].includes(operator)) {
          throw new Error(`the fake reads no ${operator} on _id`);
        }
        return [
          operator,
          ['$in', '$nin', '$ne', '$eq'].includes(operator)
            ? castIdOperand(operand)
            : operand,
        ];
      }),
    );
  }
  return storedId(value);
}

/** A model filter with its `_id` cast, at the top and inside `$and` and `$or`. */
function castIdFilter(filter: Row | undefined): Row | undefined {
  if (!filter) return filter;
  const out: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key === '_id') out[key] = castIdOperand(value);
    else if ((key === '$and' || key === '$or') && Array.isArray(value)) {
      out[key] = value.map((branch) => castIdFilter(branch as Row));
    } else out[key] = value;
  }
  return out;
}

/** MongoDB's order for the kinds this fake sorts: missing and null first. */
function compareForSort(left: unknown, right: unknown): number {
  const rank = (value: unknown) =>
    value === undefined || value === null ? 0 : 1;
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  if (rank(left) === 0) return 0;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.toHexString().localeCompare(right.toHexString());
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  throw new Error('the fake sorts only dates, numbers, ids and text');
}

/** A find's options: a `limit` and a `sort`, and nothing else. */
function findOptions(options: unknown): {
  limit?: number;
  sort?: Record<string, 1 | -1>;
} {
  if (options === undefined) return {};
  for (const key of Object.keys(options as Row)) {
    if (key !== 'limit' && key !== 'sort') {
      throw new Error(`the fake reads no find option ${key}`);
    }
  }
  return options as { limit?: number; sort?: Record<string, 1 | -1> };
}

function before(left: unknown, right: unknown): boolean {
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() < right.getTime();
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left < right;
  }
  throw new Error('the fake compares only two dates or two numbers');
}

const UPDATE_OPERATORS = new Set(['$set', '$setOnInsert', '$min', '$inc']);

/** An update applied to one row, as MongoDB applies it. */
function applyUpdate(row: Row, update: Row, inserting: boolean): void {
  for (const operator of Object.keys(update)) {
    if (!UPDATE_OPERATORS.has(operator)) {
      throw new Error(`the fake applies no update operator ${operator}`);
    }
  }
  if (inserting && update.$setOnInsert) {
    Object.assign(row, copyValue(update.$setOnInsert));
  }
  if (update.$set) Object.assign(row, copyValue(update.$set));
  for (const [field, value] of Object.entries(
    (update.$min as Row | undefined) ?? {},
  )) {
    if (!(field in row) || before(value, row[field])) {
      row[field] = copyValue(value);
    }
  }
  for (const [field, value] of Object.entries(
    (update.$inc as Row | undefined) ?? {},
  )) {
    row[field] = Number(row[field] ?? 0) + Number(value);
  }
}

/** `updateOne` over a list of rows: the first match, or an insert on an upsert. */
function updateOneIn(
  rows: Row[],
  filter: Row,
  update: Row,
  options: Row | undefined,
) {
  for (const key of Object.keys(options ?? {})) {
    if (key !== 'upsert') throw new Error(`the fake reads no option ${key}`);
  }
  const found = rows.find((row) => matches(row, filter));
  if (found) {
    applyUpdate(found, update, false);
    return {
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
    };
  }
  if (options?.upsert !== true) {
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 0,
    };
  }
  const inserted: Row = { _id: new Types.ObjectId() };
  for (const [key, value] of Object.entries(filter)) {
    if (!key.startsWith('$') && (value === null || typeof value !== 'object')) {
      inserted[key] = value;
    }
  }
  applyUpdate(inserted, update, true);
  rows.push(inserted);
  return {
    acknowledged: true,
    matchedCount: 0,
    modifiedCount: 0,
    upsertedCount: 1,
    upsertedId: inserted._id,
  };
}

/** The id `findById` takes: an ObjectId, or its hex text, as Mongoose casts it. */
function sameId(storedValue: unknown, asked: unknown): boolean {
  const askedId = storedId(asked);
  if (storedValue instanceof Types.ObjectId) {
    return askedId instanceof Types.ObjectId && storedValue.equals(askedId);
  }
  return storedValue === askedId;
}

/** A native `find`: a filter, and options of a selection and a limit only. */
function nativeFind(rows: Row[]) {
  return (filter: Row, options: Row = {}) => {
    for (const key of Object.keys(options)) {
      if (key !== 'projection' && key !== 'limit') {
        throw new Error(`the fake reads no native find option ${key}`);
      }
    }
    const found = rows
      .filter((row) => matches(row, filter))
      .slice(0, typeof options.limit === 'number' ? options.limit : undefined)
      .map((row) => project(copyRow(row), options.projection));
    return { toArray: async () => found };
  };
}

/**
 * The native database the payout record reaches through the conversions
 * model (`model.db.db`): the conversions themselves, and the payout records
 * with their indexes.
 */
function fakeNativeDb(
  conversions: Row[],
  payoutRecords: Row[],
  indexBuilt: () => boolean,
) {
  return {
    collection: (name: string) => {
      if (name === 'conversions') return { find: nativeFind(conversions) };
      if (name !== PAYOUT_RECORDS) {
        throw new Error(`the fake holds no native collection ${name}`);
      }
      return {
        find: nativeFind(payoutRecords),
        updateOne: async (filter: Row, update: Row, options?: Row) =>
          updateOneIn(payoutRecords, filter, update, options),
        listIndexes: () => ({
          toArray: async () => [
            { name: '_id_', key: { _id: 1 } },
            ...(indexBuilt() ? [PAYOUT_RECORD_ORIGIN_INDEX] : []),
          ],
        }),
      };
    },
  };
}

/** One model over one list of rows, and nothing beyond what the port asks. */
function fakeModel(rows: Row[], nativeDb?: unknown) {
  return {
    find: (
      filter: Row,
      projection?: unknown,
      options?: unknown,
      ...rest: unknown[]
    ) => {
      if (rest.length > 0) throw new Error('the fake reads no find options');
      const { limit, sort } = findOptions(options);
      return leanQuery(async () => {
        const found = rows.filter((row) => matches(row, castIdFilter(filter)));
        if (sort) {
          found.sort((left, right) => {
            for (const [key, direction] of Object.entries(sort)) {
              const order = compareForSort(left[key], right[key]);
              if (order !== 0) return direction === -1 ? -order : order;
            }
            return 0;
          });
        }
        return found
          .slice(0, typeof limit === 'number' ? limit : undefined)
          .map((row) => project(copyRow(row), projection));
      });
    },
    findOne: (filter?: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no findOne options');
      return documentQuery(() =>
        rows.find((row) => matches(row, castIdFilter(filter))),
      );
    },
    findById: (id: unknown, projection?: unknown, ...rest: unknown[]) => {
      if (rest.length > 0)
        throw new Error('the fake reads no findById options');
      return leanQuery(async () => {
        const found = rows.find((row) => sameId(row._id, id));
        return found ? project(copyRow(found), projection) : null;
      });
    },
    countDocuments: (filter: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no count options');
      return thenable(
        async () =>
          rows.filter((row) => matches(row, castIdFilter(filter))).length,
      );
    },
    updateOne: (
      filter: Row,
      update: Row,
      options?: Row,
      ...rest: unknown[]
    ) => {
      if (rest.length > 0) throw new Error('the fake reads no update options');
      return thenable(async () =>
        updateOneIn(rows, castIdFilter(filter) ?? {}, update, options),
      );
    },
    db: nativeDb ? { db: nativeDb } : undefined,
  };
}

/** A model whose every call fails with `error`, as a database that is down. */
function brokenModel(error: Error) {
  const down = () => leanQuery(() => Promise.reject(error));
  return {
    find: down,
    findOne: down,
    findById: down,
    countDocuments: down,
    updateOne: down,
  };
}

/** The adapter over six models, in the constructor's order. */
const adapterOver = (models: {
  conversions: unknown;
  users: unknown;
  feeRates: unknown;
  referralPayouts: unknown;
  offers: unknown;
  walletLines?: unknown;
}) =>
  new MongoDailyPointsAdapter(
    models.conversions as never,
    models.users as never,
    models.feeRates as never,
    models.referralPayouts as never,
    models.offers as never,
    models.walletLines as never,
  );

const brokenAdapter = (error: Error) =>
  adapterOver({
    conversions: brokenModel(error),
    users: brokenModel(error),
    feeRates: brokenModel(error),
    referralPayouts: brokenModel(error),
    offers: brokenModel(error),
    walletLines: brokenModel(error),
  });

describe('MongoDailyPointsAdapter on the fake store (CI)', () => {
  const storeDown = new Error(STORE_DOWN);
  const conversions: Row[] = [];
  const offers: Row[] = [];
  const users: Row[] = [];
  const feeRates: Row[] = [];
  const referralPayouts: Row[] = [];
  const payoutRecords: Row[] = [];
  const walletLines: Row[] = [];
  const lists = [
    conversions,
    offers,
    users,
    feeRates,
    referralPayouts,
    payoutRecords,
    walletLines,
  ];
  let payoutRecordIndexBuilt = false;
  const byId = (rows: Row[], hexId: string) =>
    rows.find(
      (row) =>
        row._id instanceof Types.ObjectId &&
        row._id.equals(new Types.ObjectId(hexId)),
    );
  const models = (withOffers: boolean, withWalletLines = true) => ({
    conversions: fakeModel(
      conversions,
      fakeNativeDb(conversions, payoutRecords, () => payoutRecordIndexBuilt),
    ),
    users: fakeModel(users),
    feeRates: fakeModel(feeRates),
    referralPayouts: fakeModel(referralPayouts),
    offers: withOffers ? fakeModel(offers) : undefined,
    walletLines: withWalletLines ? fakeModel(walletLines) : undefined,
  });

  describeDailyPointsPortContract(
    'fake store',
    () => ({
      port: () => adapterOver(models(true)),
      portWithoutOffers: () => adapterOver(models(false)),
      portWithoutWalletLines: () => adapterOver(models(true, false)),
      reset: async () => {
        for (const list of lists) list.length = 0;
        payoutRecordIndexBuilt = false;
      },
      storeConversions: async (rows) => {
        conversions.push(...rows.map((row) => stored(row, ['user_id'])));
      },
      storedConversion: async (hexId) => {
        const found = byId(conversions, hexId);
        return found ? copyRow(found) : null;
      },
      storedConversions: async () => conversions.map(copyRow),
      changeConversion: async (hexId, fields) => {
        Object.assign(byId(conversions, hexId)!, copyValue(fields));
      },
      storeMembers: async (rows) => {
        users.push(...rows.map((row) => stored(row, [])));
      },
      storeOffers: async (rows) => {
        offers.push(...rows.map((row) => stored(row, [])));
      },
      storeFeeRates: async (rows) => {
        feeRates.push(...rows.map((row) => stored(row, [])));
      },
      storedReferralPayouts: async () => referralPayouts.map(copyRow),
      buildPayoutRecordIndex: async () => {
        payoutRecordIndexBuilt = true;
      },
      storedPayoutRecords: async () => payoutRecords.map(copyRow),
      idOf: (hexId) => new Types.ObjectId(hexId),
      updateStampField: null,
      brokenPort: () => brokenAdapter(storeDown),
      // The one error the broken store raises: anything else was made around it.
      isStoreFailure: (error) => error === storeDown,
      storeFailureKind: storeDown.name,
      storeReferralPayouts: async (rows) => {
        referralPayouts.push(
          ...rows.map((row) => stored(row, ['referrer_id', 'referee_id'])),
        );
      },
      storedWalletLines: async () => walletLines.map(copyRow),
    }),
    { clawback: false },
  );

  describe('a store error', () => {
    const id = new Types.ObjectId('6561d0000000000000000001');
    const conversion = {
      _id: id,
      conversion_id: 1,
      source: 'involve',
      provider_account: 'th',
      provider_conversion_id: 'p-1',
      user_id: new Types.ObjectId('6561d0000000000000000601'),
      currency: 'THB',
      sale_amount: 250,
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_payout_key: 'legacy:purchase:conversion:involve:th:p-1',
    };
    const window = { now: new Date(1_000_000), windowDays: 90 };
    it.each<[string, (adapter: MongoDailyPointsAdapter) => Promise<unknown>]>([
      ['purchasesToMakePayable', (a) => a.purchasesToMakePayable(window)],
      [
        'makePurchasePayable',
        (a) => a.makePurchasePayable(id, { legacy_point_balance_only: true }),
      ],
      [
        'purchasesDueForPoints, by the purchase date',
        (a) =>
          a.purchasesDueForPoints({
            window: 'purchase_date',
            from: new Date(0),
            until: new Date(1),
          }),
      ],
      [
        'purchasesDueForPoints, by the approval',
        (a) => a.purchasesDueForPoints({ window: 'approval', ...window }),
      ],
      ['referralBonusPercent', (a) => a.referralBonusPercent(undefined)()],
      [
        'referralBonusHook',
        (a) =>
          a.referralBonusHook({
            rewardSettings: undefined,
            notify: undefined,
            onAttributed: undefined,
          })({
            refereeUserId: '6561d0000000000000000601',
            refereeSameAs: ['6561d0000000000000000601'],
            sourceRawPayout: 20,
            sourceCurrency: 'THB',
            sourceConversionId: 1,
            sourcePayoutKey: 'legacy:purchase:conversion:involve:th:p-1',
          }),
      ],
      [
        'awardPurchasePoints',
        (a) =>
          a.awardPurchasePoints(conversion, {
            pointService: {
              hasOtherPurchaseCredit: async () => false,
              addPointsToUser: async () => ({}),
            } as never,
            thbPerUsd: 35,
          }),
      ],
      [
        'owedReferralBonuses',
        (a) =>
          a.owedReferralBonuses(new Date(1_000_000), new Set([String(id)])),
      ],
      [
        'recordReferralBonusAttempt',
        (a) =>
          a.recordReferralBonusAttempt(id, {
            $set: { referral_bonus_dispatch_status: 'settled' },
          }),
      ],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });

      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
