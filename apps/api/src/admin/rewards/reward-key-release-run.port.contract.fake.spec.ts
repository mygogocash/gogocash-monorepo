import {
  createConnection,
  mongo,
  type Collection,
  type Connection,
  type Model,
  type Schema,
} from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import {
  describeRewardKeyReleaseRunContract,
  type RewardKeyReleaseStore,
} from './reward-key-release-run.port.contract';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ScheduledRewardSchema,
} from './schemas/scheduled-reward.schema';

/**
 * #6405 Part 15b: the release's shared contract, run in CI on the REAL
 * MongoDB adapter and the REAL `MongoTransactionAdapter` over collection
 * stand-ins. The models are Mongoose's own, so their casts, `__v`, stamps
 * and query options reach the stand-in as they reach the server.
 *
 * A stand-in keeps a transaction's writes visible to its own session only
 * until it commits; an abort drops them. A write to a row another open
 * transaction wrote, or an insert that takes a unique key another open
 * transaction holds, fails with a WriteConflict (112,
 * `TransientTransactionError`), and the stand-in session runs the whole
 * transaction again, as the driver's `withTransaction` does. An insert that
 * takes a committed unique key fails with 11000. A unique key holds only
 * once the adapter built it. The same contract runs on a real replica set in
 * `reward-key-release-run.port.contract.mongo.spec.ts`.
 */

type Row = Record<string, unknown>;
type IndexRow = { name: string; key: Row; unique?: boolean };

const TRANSIENT = 'TransientTransactionError';

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function storeError(code: number, message: string, labels: string[] = []) {
  return Object.assign(new Error(message), { code, errorLabels: labels });
}

/**
 * A transaction's stand-in session. A class instance, as a driver
 * `ClientSession` is: Mongoose deep-copies a plain object in a query's
 * options, so the stand-in would never see its own session.
 */
class StandInSession {
  readonly transaction = { isActive: true };
  private active = false;

  constructor(private readonly stores: StandIn[]) {}

  inTransaction(): boolean {
    return this.active;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      this.active = true;
      try {
        await fn();
        for (const store of this.stores) store.commit(this);
        return;
      } catch (error) {
        for (const store of this.stores) store.abort(this);
        const labels = (error as { errorLabels?: unknown }).errorLabels;
        if (Array.isArray(labels) && labels.includes(TRANSIENT)) {
          if (attempt >= 500) throw error;
          await new Promise((resolve) => setImmediate(resolve));
          continue;
        }
        throw error;
      } finally {
        this.active = false;
      }
    }
  }

  async endSession(): Promise<void> {
    this.active = false;
  }
}

function sessionOf(options: unknown): StandInSession | undefined {
  const session = (options as { session?: unknown } | undefined)?.session;
  return session instanceof StandInSession ? session : undefined;
}

type Pending = { inserted: Row[]; updated: Map<string, Row> };

class StandIn {
  private committed: Row[] = [];
  private readonly pending = new Map<StandInSession, Pending>();
  private built: IndexRow[] = [{ name: '_id_', key: { _id: 1 } }];

  private own(session: StandInSession | undefined): Pending | undefined {
    if (session === undefined) return undefined;
    let state = this.pending.get(session);
    if (!state) {
      state = { inserted: [], updated: new Map() };
      this.pending.set(session, state);
    }
    return state;
  }

  visibleTo(session: StandInSession | undefined): Row[] {
    const state = session ? this.pending.get(session) : undefined;
    return [
      ...this.committed.map(
        (row) => state?.updated.get(String(row._id)) ?? row,
      ),
      ...(state?.inserted ?? []),
    ];
  }

  private heldByAnother(
    session: StandInSession | undefined,
    taken: (row: Row) => boolean,
  ): boolean {
    for (const [other, state] of this.pending) {
      if (other === session) continue;
      if (state.inserted.some(taken)) return true;
      if ([...state.updated.values()].some(taken)) return true;
    }
    return false;
  }

  insert(row: Row, session: StandInSession | undefined): void {
    for (const index of this.built.filter((each) => each.unique)) {
      const fields = Object.keys(index.key);
      const taken = (each: Row) =>
        fields.every((field) =>
          mongoFilterMatches(each, { [field]: row[field] }),
        );
      if (this.heldByAnother(session, taken)) {
        throw storeError(112, 'WriteConflict', [TRANSIENT]);
      }
      if (this.visibleTo(session).some(taken)) {
        throw storeError(11000, 'E11000 duplicate key error');
      }
    }
    const copy = bsonCopy(row);
    const state = this.own(session);
    if (state) state.inserted.push(copy);
    else this.committed.push(copy);
  }

  /** `$inc` (and `$set`) on the first row `filter` matches; null when none does. */
  increment(
    filter: Row,
    update: Row,
    session: StandInSession | undefined,
  ): Row | null {
    // `$set` and `$setOnInsert` carry the schema's stamps (`timestamps:
    // true`); with no upsert, `$setOnInsert` writes nothing.
    const {
      $inc,
      $set = {},
      $setOnInsert: _noUpsert,
      ...others
    } = update as {
      $inc?: Record<string, number>;
      $set?: Row;
      $setOnInsert?: Row;
    };
    if (!$inc || Object.keys(others).length > 0) {
      throw new Error(
        `the stand-in applies $inc and $set only: ${Object.keys(update).join(', ')}`,
      );
    }
    const before = this.visibleTo(session).find((row) =>
      mongoFilterMatches(row, filter),
    );
    if (!before) return null;
    const id = String(before._id);
    if (this.heldByAnother(session, (row) => String(row._id) === id)) {
      throw storeError(112, 'WriteConflict', [TRANSIENT]);
    }
    const after = bsonCopy({ ...before, ...$set });
    for (const [field, by] of Object.entries($inc)) {
      after[field] = Number(after[field] ?? 0) + by;
    }
    const state = this.own(session);
    if (!state) {
      this.committed = this.committed.map((row) =>
        String(row._id) === id ? after : row,
      );
    } else if (state.inserted.some((row) => String(row._id) === id)) {
      state.inserted = state.inserted.map((row) =>
        String(row._id) === id ? after : row,
      );
    } else {
      state.updated.set(id, after);
    }
    return before;
  }

  buildIndex(key: Row, options: { name: string; unique?: boolean }): void {
    if (!this.built.some((index) => index.name === options.name)) {
      this.built.push({
        name: options.name,
        key,
        ...(options.unique ? { unique: true } : {}),
      });
    }
  }

  commit(session: StandInSession): void {
    const state = this.pending.get(session);
    if (!state) return;
    this.committed = this.committed.map(
      (row) => state.updated.get(String(row._id)) ?? row,
    );
    this.committed.push(...state.inserted);
    this.pending.delete(session);
  }

  abort(session: StandInSession): void {
    this.pending.delete(session);
  }

  reset(): void {
    this.committed = [];
    this.pending.clear();
    this.built = [{ name: '_id_', key: { _id: 1 } }];
  }

  stored(): Row[] {
    return this.committed
      .map((row) => bsonCopy(row))
      .sort((a, b) => String(a._id).localeCompare(String(b._id)));
  }

  indexes(): IndexRow[] {
    return this.built.map((index) => ({ ...index }));
  }

  /** Answers the collection's calls the adapter sends, through Mongoose. */
  serve(collection: Collection): void {
    jest.spyOn(collection, 'findOne').mockImplementation((async (
      filter: Row,
      options?: { projection?: Row },
    ) => {
      const row = this.visibleTo(sessionOf(options)).find((each) =>
        mongoFilterMatches(each, filter),
      );
      if (!row) return null;
      const projection = options?.projection;
      return bsonCopy(projection ? projectFields(row, projection)! : row);
    }) as never);
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation((async (
      filter: Row,
      update: Row,
      options?: { projection?: Row; upsert?: boolean },
    ) => {
      if (options?.upsert) throw new Error('the stand-in takes no upsert');
      const before = this.increment(filter, update, sessionOf(options));
      if (!before) return null;
      const projection = options?.projection;
      return bsonCopy(projection ? projectFields(before, projection)! : before);
    }) as never);
    jest.spyOn(collection, 'insertOne').mockImplementation((async (
      row: Row,
      options?: unknown,
    ) => {
      this.insert(row, sessionOf(options));
      return { acknowledged: true, insertedId: row._id };
    }) as never);
    jest.spyOn(collection, 'createIndex').mockImplementation((async (
      key: Row,
      options: { name: string; unique?: boolean },
    ) => {
      this.buildIndex(key, options);
      return options.name;
    }) as never);
  }
}

/** A database that fails every read and refuses every write and index build. */
function failing(collection: Collection): void {
  const failure = () =>
    Promise.reject(storeError(166, 'the stand-in database is down'));
  for (const method of [
    'findOne',
    'findOneAndUpdate',
    'insertOne',
    'createIndex',
  ] as const) {
    jest.spyOn(collection, method).mockImplementation(failure as never);
  }
}

const SCHEMAS: Record<
  Exclude<RewardKeyReleaseStore, 'activity'>,
  { model: string; schema: Schema; collection: string }
> = {
  refusals: {
    model: RewardKeyRefusal.name,
    schema: RewardKeyRefusalSchema,
    collection: 'reward_key_refusals',
  },
  releases: {
    model: RewardKeyRelease.name,
    schema: RewardKeyReleaseSchema,
    collection: 'reward_key_releases',
  },
  users: { model: User.name, schema: UserSchema, collection: 'users' },
  conversions: {
    model: Conversion.name,
    schema: ConversionSchema,
    collection: 'conversions',
  },
  walletAdjustments: {
    model: WalletAdjustment.name,
    schema: WalletAdjustmentSchema,
    collection: 'walletadjustments',
  },
  scheduledRewards: {
    model: ScheduledReward.name,
    schema: ScheduledRewardSchema,
    collection: 'scheduled_rewards',
  },
};
const NAMES = Object.keys(SCHEMAS) as Array<keyof typeof SCHEMAS>;

const connection: Connection = createConnection();
let modelCount = 0;

/** Fresh models on the stores' collections (or the failing ones): no index built yet. */
function modelsOn(prefix: string): Record<keyof typeof SCHEMAS, Model<never>> {
  modelCount += 1;
  return Object.fromEntries(
    NAMES.map((name) => [
      name,
      connection.model(
        `${SCHEMAS[name].model}_${prefix}_${modelCount}`,
        SCHEMAS[name].schema,
        `${prefix}${SCHEMAS[name].collection}`,
      ),
    ]),
  ) as unknown as Record<keyof typeof SCHEMAS, Model<never>>;
}

function adapterOn(prefix: string): MongoRewardKeyReleaseAdapter {
  const models = modelsOn(prefix);
  return new MongoRewardKeyReleaseAdapter(
    models.releases,
    models.refusals,
    models.users,
    models.conversions,
    models.walletAdjustments,
    models.scheduledRewards,
  );
}

const stores = Object.fromEntries(
  [...NAMES, 'activity' as const].map((name) => [name, new StandIn()]),
) as Record<RewardKeyReleaseStore, StandIn>;
{
  const first = modelsOn('');
  for (const name of NAMES) stores[name].serve(first[name].collection);
  const broken = modelsOn('broken_');
  for (const name of NAMES) failing(broken[name].collection);
}
const everyStore = Object.values(stores);
const transactions = new MongoTransactionAdapter({
  startSession: async () => new StandInSession(everyStore),
} as unknown as Connection);
let activityFailure: Error | undefined;

afterAll(async () => {
  await connection.close();
});

describeRewardKeyReleaseRunContract(
  'MongoRewardKeyReleaseAdapter over collection stand-ins (CI)',
  () => ({
    port: () => adapterOn(''),
    brokenPort: () => adapterOn('broken_'),
    isStoreDownError: (error) =>
      error instanceof Error &&
      (error as Error & { code?: unknown }).code === 166 &&
      error.message === 'the stand-in database is down',
    transactions: () => transactions,
    activity: () => ({
      appendRequiredInTx: async (input, tx) => {
        if (activityFailure) throw activityFailure;
        const standIn = tx
          ? (mongoSessionOf(tx) as unknown as StandInSession)
          : undefined;
        stores.activity.insert(
          {
            _id: new mongo.ObjectId(),
            ...input,
            in_transaction: standIn?.inTransaction() === true,
          },
          standIn,
        );
      },
    }),
    failActivity(error) {
      activityFailure = error;
    },
    async reset() {
      activityFailure = undefined;
      for (const store of everyStore) store.reset();
    },
    async store(name, row, tx) {
      const session = tx
        ? (mongoSessionOf(tx) as unknown as StandInSession)
        : undefined;
      stores[name].insert(row, session);
    },
    async stored(name) {
      return stores[name].stored();
    },
    async indexes(name) {
      return stores[name].indexes();
    },
  }),
);
