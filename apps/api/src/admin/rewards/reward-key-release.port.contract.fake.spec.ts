import {
  createConnection,
  mongo,
  type ClientSession,
  type Collection,
  type Model,
} from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import { describeRewardKeyReleasePortContract } from './reward-key-release.port.contract';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';

/**
 * #6405 Part 15a: the reward key store's shared contract, run in CI on the
 * REAL MongoDB adapter over collection stand-ins. The models are Mongoose's
 * own, so their casts, `__v` and query options reach the stand-in as they
 * reach the server. A stand-in keeps the rows a transaction wrote visible to
 * that transaction's session only, until it commits; an abort drops them. It
 * compares values as MongoDB does and never casts a stored value. The same
 * contract runs on a real replica set in
 * `reward-key-release.port.contract.mongo.spec.ts`.
 */

type Row = Record<string, unknown>;
type IndexRow = { name: string; key: Row; unique?: boolean };

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function storeError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

/** The equality fields of a filter, which an upsert's new row takes. */
function equalityFields(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, value]) =>
        !key.startsWith('$') &&
        !(
          value !== null &&
          typeof value === 'object' &&
          !(value instanceof mongo.ObjectId) &&
          !(value instanceof Date) &&
          Object.keys(value).some((op) => op.startsWith('$'))
        ),
    ),
  );
}

/**
 * A transaction's stand-in session. A class instance, as a driver
 * `ClientSession` is: Mongoose deep-copies a plain object in a query's
 * options, so the stand-in would never see its own session.
 */
class StandInSession {
  readonly transaction = { isActive: true };
}

function transactionOf(session: unknown): StandInSession | undefined {
  return session instanceof StandInSession ? session : undefined;
}

function standIn(collection: Collection) {
  let committed: Row[] = [];
  const pending = new Map<unknown, Row[]>();
  let indexes: IndexRow[] = [{ name: '_id_', key: { _id: 1 } }];

  const visibleTo = (session: unknown): Row[] => [
    ...committed,
    ...(transactionOf(session) === undefined
      ? []
      : (pending.get(transactionOf(session)) ?? [])),
  ];

  const uniqueKeys = () =>
    indexes.filter((index) => index.unique).map((index) => index.key);

  const insert = (row: Row, session: unknown) => {
    for (const key of uniqueKeys()) {
      const fields = Object.keys(key);
      const taken = [...committed, ...[...pending.values()].flat()].some(
        (each) =>
          fields.every((field) =>
            mongoFilterMatches(each, { [field]: row[field] }),
          ),
      );
      if (taken) throw storeError(11000, 'E11000 duplicate key error');
    }
    const copy = bsonCopy(row);
    const transaction = transactionOf(session);
    if (transaction === undefined) committed.push(copy);
    else {
      pending.set(transaction, [...(pending.get(transaction) ?? []), copy]);
    }
  };

  jest.spyOn(collection, 'findOne').mockImplementation((async (
    filter: Row,
    options?: { projection?: Row; session?: unknown },
  ) => {
    const row = visibleTo(options?.session).find((each) =>
      mongoFilterMatches(each, filter),
    );
    if (!row) return null;
    const projection = options?.projection;
    return bsonCopy(projection ? projectFields(row, projection)! : row);
  }) as never);

  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Record<string, Row>,
    options?: { upsert?: boolean; session?: unknown },
  ) => {
    const { $set = {}, $setOnInsert = {}, ...others } = update;
    if (Object.keys(others).length > 0) {
      throw new Error(
        `the stand-in does not apply ${Object.keys(others).join(', ')}`,
      );
    }
    const session = options?.session;
    const rows = visibleTo(session);
    const index = rows.findIndex((each) => mongoFilterMatches(each, filter));
    if (index !== -1) {
      const before = rows[index];
      const after = bsonCopy({ ...before, ...$set });
      const modified = !Buffer.from(mongo.BSON.serialize(before)).equals(
        Buffer.from(mongo.BSON.serialize(after)),
      );
      if (modified) {
        committed = committed.map((each) => (each === before ? after : each));
        const own = pending.get(transactionOf(session));
        if (own) {
          pending.set(
            transactionOf(session),
            own.map((each) => (each === before ? after : each)),
          );
        }
      }
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: modified ? 1 : 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    if (!options?.upsert) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const _id = new mongo.ObjectId();
    insert(
      { _id, ...equalityFields(filter), ...$setOnInsert, ...$set },
      session,
    );
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedId: _id,
    };
  }) as never);

  jest.spyOn(collection, 'createIndex').mockImplementation((async (
    key: Row,
    options: { name: string; unique?: boolean },
  ) => {
    if (!indexes.some((index) => index.name === options.name)) {
      indexes.push({
        name: options.name,
        key,
        ...(options.unique ? { unique: true } : {}),
      });
    }
    return options.name;
  }) as never);

  return {
    reset() {
      committed = [];
      pending.clear();
      indexes = [{ name: '_id_', key: { _id: 1 } }];
    },
    store(row: Row, session?: unknown) {
      insert(row, session);
    },
    stored(): Row[] {
      return committed
        .map((row) => bsonCopy(row))
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
    indexes(): IndexRow[] {
      return indexes.map((index) => ({ ...index }));
    },
    commit(session: unknown) {
      committed.push(...(pending.get(transactionOf(session)) ?? []));
      pending.delete(transactionOf(session));
    },
    abort(session: unknown) {
      pending.delete(transactionOf(session));
    },
  };
}

/** A database that fails every read and refuses every write and index build. */
function failing(collection: Collection) {
  const failure = () =>
    Promise.reject(storeError(166, 'the stand-in database is down'));
  jest.spyOn(collection, 'findOne').mockImplementation(failure as never);
  jest.spyOn(collection, 'updateOne').mockImplementation(failure as never);
  jest.spyOn(collection, 'createIndex').mockImplementation(failure as never);
}

const RELEASES = 'reward_key_releases';
const REFUSALS = 'reward_key_refusals';

const connection = createConnection();
let modelCount = 0;
/** A fresh pair of models on one pair of collections: no index built yet. */
function modelsOn(releases: string, refusals: string) {
  modelCount += 1;
  return {
    releases: connection.model(
      `${RewardKeyRelease.name}_${releases}_${modelCount}`,
      RewardKeyReleaseSchema,
      releases,
    ) as unknown as Model<RewardKeyRelease>,
    refusals: connection.model(
      `${RewardKeyRefusal.name}_${refusals}_${modelCount}`,
      RewardKeyRefusalSchema,
      refusals,
    ) as unknown as Model<RewardKeyRefusal>,
  };
}

const first = modelsOn(RELEASES, REFUSALS);
const releases = standIn(first.releases.collection);
const refusals = standIn(first.refusals.collection);
const brokenFirst = modelsOn(`broken_${RELEASES}`, `broken_${REFUSALS}`);
failing(brokenFirst.releases.collection);
failing(brokenFirst.refusals.collection);

afterAll(async () => {
  await connection.close();
});

describeRewardKeyReleasePortContract(
  'MongoRewardKeyReleaseAdapter over collection stand-ins (CI)',
  () => ({
    port: () => {
      const models = modelsOn(RELEASES, REFUSALS);
      return new MongoRewardKeyReleaseAdapter(models.releases, models.refusals);
    },
    models: () => modelsOn(RELEASES, REFUSALS),
    brokenPort: () => {
      const models = modelsOn(`broken_${RELEASES}`, `broken_${REFUSALS}`);
      return new MongoRewardKeyReleaseAdapter(models.releases, models.refusals);
    },
    brokenModels: () => modelsOn(`broken_${RELEASES}`, `broken_${REFUSALS}`),
    async reset() {
      releases.reset();
      refusals.reset();
    },
    async storeRelease(row, session) {
      releases.store(row, session);
    },
    async storeRefusal(row, session) {
      refusals.store(row, session);
    },
    async storedRefusals() {
      return refusals.stored();
    },
    async refusalIndexes() {
      return refusals.indexes();
    },
    async inTransaction(fn) {
      const session = new StandInSession() as unknown as ClientSession;
      try {
        const result = await fn(session);
        releases.commit(session);
        refusals.commit(session);
        return result;
      } catch (error) {
        releases.abort(session);
        refusals.abort(session);
        throw error;
      }
    },
  }),
);
