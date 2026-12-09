import mongoose, { type Schema } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import type { MemberMergeWriteStoreKind } from '../member-merge-write.port.contract';
import { MemberMerge, MemberMergeSchema } from '../schemas/member-merge.schema';
import {
  FakeTxCollection,
  fakeTxConnection,
  type Doc,
  type FakeTxSession,
  type Op,
} from './fake-member-merge-tx';

/**
 * In-memory stand-ins for the four models the merge write reaches (#6405
 * Part 5, PR B), for `MemberMergeWritePort`'s contract on a store CI can
 * run. The real MongoDB spec skips in CI.
 *
 * - Transactions are `fake-member-merge-tx.ts`'s: a session's writes stay
 *   its own until commit, a row another open transaction wrote is a
 *   WriteConflict (code 112, transient), and a unique key a committed row
 *   holds is E11000. `MongoTransactionAdapter` runs on `connection`.
 * - The merge records' `merge_id` is unique only after `createIndexes()`,
 *   as on a database where the API never builds indexes itself
 *   (`autoIndex: false`).
 * - The filter is cast by Mongoose itself (the real schema on an
 *   unconnected Mongoose), so an ObjectId path casts a hex text to an
 *   ObjectId (memberships' `user_id`) and a Mixed path casts nothing
 *   (withdrawals' `user_id`, #2867). A read is then matched as MongoDB
 *   matches (`mongoFilterMatches`); a write as `fake-member-merge-tx.ts`
 *   matches (`$in`, equality, and `null` for a missing field).
 * - `create` builds each row as Mongoose does (casts and defaults).
 * - Each model answers only the calls the adapter sends, in the chain main
 *   sends; any other method is missing. Every call is kept in `calls`.
 * - A projection is `{ field: 1 }` entries, with `_id: 0` to leave the id
 *   out. `findOneAndUpdate` answers the row after the update only.
 * - `failWith` makes every call fail with that value when it runs.
 */
export type FakeMergeWriteCall = {
  model: string;
  method: string;
  /** The query method calls after the model call, in order. */
  chain: string[];
  filter?: Doc;
  update?: Doc;
  options?: Doc;
  select?: unknown;
  limit?: number;
  session: boolean;
};

function project(doc: Doc, projection: unknown): Doc {
  const spec = projection as Doc;
  const fields = Object.entries(spec).filter(([key]) => key !== '_id');
  if (!fields.every(([, value]) => value === 1)) {
    throw new Error(`the fake reads only { field: 1 }, not ${String(spec)}`);
  }
  const out: Doc = {};
  if (spec._id !== 0 && doc._id !== undefined) out._id = doc._id;
  for (const [field] of fields) {
    if (doc[field] !== undefined) out[field] = doc[field];
  }
  return out;
}

export class FakeMergeWriteModel {
  collection: FakeTxCollection;
  failWith: unknown = undefined;
  private readonly caster: mongoose.Model<Doc>;
  /** Whether `createIndexes()` built the unique keys since the last drop. */
  private indexed = false;

  constructor(
    readonly name: string,
    schema: Schema,
    private readonly ops: Op[],
    readonly calls: FakeMergeWriteCall[],
    private readonly uniqueAfterIndexes: readonly string[] = [],
  ) {
    this.caster = new mongoose.Mongoose().model<Doc>(name, schema);
    this.collection = new FakeTxCollection(name, ops);
  }

  /** Forgets the unique keys, as `dropIndexes()` does. */
  dropIndexes(): void {
    this.rebuild([]);
    this.indexed = false;
  }

  private rebuild(unique: readonly string[]): void {
    const next = new FakeTxCollection(this.name, this.ops, unique);
    next.rows.push(...this.collection.rows);
    this.collection = next;
  }

  private cast(filter: Doc): Doc {
    return this.caster.find(filter).cast(this.caster) as Doc;
  }

  private async begin(call: FakeMergeWriteCall, session?: FakeTxSession) {
    call.session = Boolean(session);
    await this.collection.record(call.method, session);
    if (this.failWith !== undefined) throw this.failWith;
  }

  private chain<T>(
    call: FakeMergeWriteCall,
    steps: readonly string[],
    run: (session?: FakeTxSession) => Promise<T>,
  ) {
    let session: FakeTxSession | undefined;
    const query: Record<string, unknown> = {
      exec: () => {
        call.chain.push('exec');
        return run(session);
      },
    };
    const apply: Record<string, (value: never) => void> = {
      select: (value) => (call.select = value),
      limit: (value: number) => (call.limit = value),
      session: (value: FakeTxSession | null) => (session = value ?? undefined),
      lean: () => undefined,
    };
    for (const step of steps) {
      query[step] = (value: never) => {
        call.chain.push(step);
        apply[step](value);
        return query;
      };
    }
    return query;
  }

  private newCall(method: string, extra: Partial<FakeMergeWriteCall> = {}) {
    const call: FakeMergeWriteCall = {
      model: this.name,
      method,
      chain: [],
      session: false,
      ...extra,
    };
    this.calls.push(call);
    return call;
  }

  async createIndexes(): Promise<void> {
    const call = this.newCall('createIndexes');
    await this.begin(call);
    // An index that exists is left as it is (#6405 Part 6b): MongoDB does
    // not rebuild it, and a rebuild here would drop the staged writes of a
    // transaction that is still open.
    if (this.indexed) return;
    this.rebuild(this.uniqueAfterIndexes);
    this.indexed = true;
  }

  find(filter: Doc) {
    const call = this.newCall('find', { filter });
    return this.chain(
      call,
      ['select', 'limit', 'session', 'lean'],
      async (session) => {
        await this.begin(call, session);
        const cast = this.cast(filter);
        const rows = this.collection
          .visible(session)
          .map((entry) => entry.doc)
          .filter((doc) => mongoFilterMatches(doc, cast))
          .slice(0, call.limit ?? undefined);
        return rows.map((doc) =>
          call.select === undefined ? { ...doc } : project(doc, call.select),
        );
      },
    );
  }

  findOne(filter: Doc) {
    const call = this.newCall('findOne', { filter });
    return this.chain(call, ['lean'], async (session) => {
      await this.begin(call, session);
      const cast = this.cast(filter);
      const hit = this.collection
        .visible(session)
        .find((entry) => mongoFilterMatches(entry.doc, cast));
      return hit ? { ...hit.doc } : null;
    });
  }

  async create(docs: Doc[], options: { session?: FakeTxSession } = {}) {
    const call = this.newCall('create', { options: { ...options } });
    await this.begin(call, options.session);
    return docs.map((doc) =>
      this.collection.insert(
        new this.caster(doc).toObject({ virtuals: false }) as Doc,
        options.session,
      ),
    );
  }

  findOneAndUpdate(filter: Doc, update: Doc, options: Doc = {}) {
    const call = this.newCall('findOneAndUpdate', { filter, update, options });
    return this.chain(call, ['lean'], async () => {
      const session = options.session as FakeTxSession | undefined;
      await this.begin(call, session);
      if (options.returnDocument !== 'after') {
        throw new Error('the fake answers only returnDocument: after');
      }
      const after = this.collection.update(this.cast(filter), update, session);
      if (!after) return null;
      return options.projection ? project(after, options.projection) : after;
    });
  }

  updateOne(filter: Doc, update: Doc, options: Doc = {}) {
    const call = this.newCall('updateOne', { filter, update, options });
    return this.chain(call, [], async () => {
      const session = options.session as FakeTxSession | undefined;
      await this.begin(call, session);
      const after = this.collection.update(this.cast(filter), update, session);
      return { matchedCount: after ? 1 : 0, modifiedCount: after ? 1 : 0 };
    });
  }
}

export type FakeMemberMergeWriteModels = Record<
  MemberMergeWriteStoreKind,
  FakeMergeWriteModel
> & {
  /** Sessions for `MongoTransactionAdapter`. */
  connection: ReturnType<typeof fakeTxConnection>;
  /** Every call of every model, in the order it was made. */
  calls: FakeMergeWriteCall[];
};

/** Four empty models on the real schemas, sharing one call log. */
export function fakeMemberMergeWriteModels(): FakeMemberMergeWriteModels {
  const ops: Op[] = [];
  const calls: FakeMergeWriteCall[] = [];
  const model = (name: string, schema: Schema, unique: string[] = []) =>
    new FakeMergeWriteModel(name, schema, ops, calls, unique);
  return {
    users: model(User.name, UserSchema),
    merges: model(MemberMerge.name, MemberMergeSchema, ['merge_id']),
    withdraws: model(Withdraw.name, WithdrawSchema),
    memberships: model(Membership.name, MembershipSchema),
    connection: fakeTxConnection(),
    calls,
  };
}
