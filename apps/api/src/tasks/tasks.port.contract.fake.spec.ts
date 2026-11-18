import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { describeTasksPortContract } from './tasks.port.contract';

/**
 * The tasks port contract on an in-memory fake (#6401 Parts 10a and 10b). CI
 * runs this file. `tasks.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 *
 * The fake is of the seven models the adapter takes, so the real adapter runs
 * over it, and so do the three helpers it hands its models to (the purchase
 * writer, the referral bonus hook and the offer cap index). It does not cast
 * a filter: an ObjectId matches only an equal ObjectId and a string only an
 * equal string. The one cast it makes is `findById`'s, which takes a hex text
 * for an ObjectId `_id` as Mongoose does. It honours exactly what the adapter
 * and those helpers ask of it and no more: the filter (read by the shared
 * `mongoFilterMatches`, which throws on an operator it does not know), a
 * selection that names its keys or lists them in a string, `lean`, a hydrated
 * read (a copy whose prototype carries `toObject`, as a document's does),
 * `countDocuments`, and an update made of `$set`, `$setOnInsert`, `$min` and
 * `$inc`, applied to the first row that matches, or inserted on an upsert. The
 * quest model's database holds the special-point manifests, read and written
 * as raw rows. Rows come back in the order they were stored, as a collection
 * with no index returns them, and each read hands out copies, so a later
 * write never changes a row a caller already holds. It keeps no update stamp.
 */

const STORE_DOWN = 'database unavailable';
const MANIFESTS = 'legacyrewardmanifests';

type Row = Record<string, unknown>;

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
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

/** The special-point manifests, as raw rows on the quest model's database. */
function fakeRawCollection(rows: Row[]) {
  return {
    findOne: async (filter: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no findOne options');
      const found = rows.find((row) => matches(row, filter));
      return found ? copyRow(found) : null;
    },
    updateOne: async (filter: Row, update: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no update options');
      return updateOneIn(rows, filter, update, undefined);
    },
  };
}

/** One model over one list of rows, and nothing beyond what the port asks. */
function fakeModel(rows: Row[], manifests?: Row[]) {
  return {
    find: (filter: Row, projection?: unknown, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no find options');
      return leanQuery(async () =>
        rows
          .filter((row) => matches(row, filter))
          .map((row) => project(copyRow(row), projection)),
      );
    },
    findOne: (filter?: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no findOne options');
      return documentQuery(() => rows.find((row) => matches(row, filter)));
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
        async () => rows.filter((row) => matches(row, filter)).length,
      );
    },
    updateOne: (
      filter: Row,
      update: Row,
      options?: Row,
      ...rest: unknown[]
    ) => {
      if (rest.length > 0) throw new Error('the fake reads no update options');
      return thenable(async () => updateOneIn(rows, filter, update, options));
    },
    findOneAndUpdate: (filter: Row, update: Row, options?: Row) => {
      for (const key of Object.keys(options ?? {})) {
        if (key !== 'returnDocument') {
          throw new Error(`the fake reads no option ${key}`);
        }
      }
      return thenable(async () => {
        const found = rows.find((row) => matches(row, filter));
        if (!found) return null;
        const prior = copyRow(found);
        applyUpdate(found, update, false);
        return documentOf(options?.returnDocument === 'after' ? found : prior);
      });
    },
    db: manifests
      ? {
          collection: (name: string) => {
            if (name !== MANIFESTS) {
              throw new Error(`the fake holds no collection ${name}`);
            }
            return fakeRawCollection(manifests);
          },
        }
      : undefined,
  };
}

/** A model whose every call fails with `error`, as a database that is down. */
function brokenModel(error: Error) {
  const down = () => leanQuery(() => Promise.reject(error));
  const raw = {
    findOne: () => Promise.reject(error),
    updateOne: () => Promise.reject(error),
  };
  return {
    find: down,
    findOne: down,
    findById: down,
    countDocuments: down,
    updateOne: down,
    findOneAndUpdate: down,
    db: { collection: () => raw },
  };
}

/** The adapter over seven models, in the constructor's order. */
const adapterOver = (models: {
  conversions: unknown;
  transitions: unknown;
  offers: unknown;
  quests: unknown;
  users: unknown;
  feeRates: unknown;
  referralPayouts: unknown;
}) =>
  new MongoTasksAdapter(
    models.conversions as never,
    models.transitions as never,
    models.offers as never,
    models.quests as never,
    models.users as never,
    models.feeRates as never,
    models.referralPayouts as never,
  );

const brokenAdapter = (error: Error) =>
  adapterOver({
    conversions: brokenModel(error),
    transitions: brokenModel(error),
    offers: brokenModel(error),
    quests: brokenModel(error),
    users: brokenModel(error),
    feeRates: brokenModel(error),
    referralPayouts: brokenModel(error),
  });

describe('MongoTasksAdapter on the fake store (CI)', () => {
  const conversions: Row[] = [];
  const transitions: Row[] = [];
  const offers: Row[] = [];
  const quests: Row[] = [];
  const manifests: Row[] = [];
  const users: Row[] = [];
  const feeRates: Row[] = [];
  const referralPayouts: Row[] = [];
  const lists = [
    conversions,
    transitions,
    offers,
    quests,
    manifests,
    users,
    feeRates,
    referralPayouts,
  ];
  const byId = (rows: Row[], hexId: string) =>
    rows.find(
      (row) =>
        row._id instanceof Types.ObjectId &&
        row._id.equals(new Types.ObjectId(hexId)),
    );

  describeTasksPortContract('fake store', () => ({
    port: () =>
      adapterOver({
        conversions: fakeModel(conversions),
        transitions: fakeModel(transitions),
        offers: fakeModel(offers),
        quests: fakeModel(quests, manifests),
        users: fakeModel(users),
        feeRates: fakeModel(feeRates),
        referralPayouts: fakeModel(referralPayouts),
      }),
    reset: async () => {
      for (const list of lists) list.length = 0;
    },
    storeConversions: async (rows) => {
      conversions.push(...rows.map((row) => stored(row, ['user_id'])));
    },
    storeTransitions: async (rows) => {
      transitions.push(...rows.map((row) => stored(row, [])));
    },
    storedConversion: async (hexId) => {
      const found = byId(conversions, hexId);
      return found ? copyRow(found) : null;
    },
    storedConversions: async () => conversions.map(copyRow),
    changeConversion: async (hexId, fields) => {
      Object.assign(byId(conversions, hexId)!, copyValue(fields));
    },
    storeQuests: async (rows) => {
      quests.push(...rows.map((row) => stored(row, [])));
    },
    storedQuest: async (hexId) => {
      const found = byId(quests, hexId);
      return found ? copyRow(found) : null;
    },
    questRecord: async (hexId) => {
      const found = byId(quests, hexId);
      return found ? copyRow(found) : null;
    },
    storeManifests: async (rows) => {
      manifests.push(
        ...rows.map((row) => {
          const copy = stored(row, ['quest_id']);
          copy.recipients = ((copy.recipients as Row[] | undefined) ?? []).map(
            (recipient) => ({
              ...recipient,
              user_id: storedId(recipient.user_id),
            }),
          );
          return copy;
        }),
      );
    },
    storedManifest: async (manifestKey) => {
      const found = manifests.find((row) => row.manifest_key === manifestKey);
      return found ? copyRow(found) : null;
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
    idOf: (hexId) => new Types.ObjectId(hexId),
    updateStampField: null,
    questUpdateStampField: null,
    brokenPort: () => brokenAdapter(new Error(STORE_DOWN)),
  }));

  describe('a store error', () => {
    const id = new Types.ObjectId('6561c0000000000000000001');
    const address = {
      source: 'involve',
      provider_account: 'th',
      provider_conversion_id: 'p-1',
    };
    const fence = {
      manifest_key: 'k',
      manifest_hash: 'h',
      quest_config_checksum: 'c',
    };
    it.each<[string, (adapter: MongoTasksAdapter) => Promise<unknown>]>([
      [
        'nonCanonicalApprovedConversionIds',
        (a) => a.nonCanonicalApprovedConversionIds(),
      ],
      [
        'nonCanonicalApprovedConversion',
        (a) => a.nonCanonicalApprovedConversion(id),
      ],
      [
        'keepPartnerPaidWord',
        (a) => a.keepPartnerPaidWord(id, 'paid', { partner_status: 'paid' }),
      ],
      ['conversionTransitions', (a) => a.conversionTransitions(address)],
      [
        'purchasesDueForPoints',
        (a) => a.purchasesDueForPoints(new Date(0), new Date(1)),
      ],
      ['pendingPartnerConversionIds', (a) => a.pendingPartnerConversionIds()],
      ['dueSpecialPointQuest', (a) => a.dueSpecialPointQuest(new Date(0))],
      ['specialPointManifest', (a) => a.specialPointManifest('k')],
      [
        'completeSpecialPointManifest',
        (a) => a.completeSpecialPointManifest(fence, new Date(0)),
      ],
      [
        'markSpecialPointsPaid',
        (a) => a.markSpecialPointsPaid(id, 'c', new Date(0)),
      ],
      ['referralBonusPercent', (a) => a.referralBonusPercent(undefined)()],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });

      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
