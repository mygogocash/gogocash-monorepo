import mongoose, { type Schema, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import type { CompensationOrderStore } from '../compensation-order.port.contract';

/**
 * In-memory stand-ins for the four models `MongoCompensationOrderAdapter`
 * holds (Offer, WalletAdjustment, Conversion, MissionOrder) and for the
 * connection the real `MongoTransactionAdapter` opens sessions on, so the
 * REAL adapter and the real transaction adapter run the port's contract in
 * CI, where the real-MongoDB spec skips (#6405 Part 17c).
 *
 * - Each model answers only the reads the adapter sends: `findOne(filter)`
 *   and `find(filter, projection)`, then any of `select`, `sort`, `session`
 *   and `lean`, awaited. Any other method is missing, any argument more than
 *   those is refused, and a read that is not lean is refused, so an adapter
 *   that adds a call, an option or a hydrated read fails here.
 * - A filter is cast by Mongoose itself (each model is the real schema on an
 *   unconnected Mongoose, and `Query.cast` gives the filter Mongoose would
 *   send), then compared as MongoDB compares it (`mongoFilterMatches`).
 * - A projection (`select(text)` or `find`'s second argument) keeps `_id`
 *   and the named fields the row stores. A sort ranks values by BSON type
 *   first, as MongoDB does (a missing field or null, then numbers, strings,
 *   ObjectIds, booleans, dates), and keeps the stored order for ties.
 * - Rows come back as stored copies, in the order stored.
 * - `session(s)` takes only null or a session this store's connection
 *   opened; a session is a class instance, so Mongoose would pass it as it
 *   is (lesson `2026-12-05-a-fake-session-must-be-a-class-instance`).
 *
 * Every read is kept in `calls`, in the order made, with its arguments and
 * each chain step with its own arguments, a session shown as `IN_THE_RUN`.
 * A broken store fails every read when it runs, with its one `failure`
 * error, so a contract can tell that error from one an adapter made.
 */
type Row = Record<string, unknown>;

/** How the run's session shows in a call's chain. */
export const IN_THE_RUN = '<the run session>';

const STORE_DOWN = 'database unavailable';

export type FakeCompensationOrderCall = {
  model: string;
  method: 'findOne' | 'find';
  args: unknown[];
  /** Each step after the model call, with its arguments: `['session', null]`. */
  chain: unknown[][];
};

/** A model stand-in refuses what the adapter never sends, loudly. */
function refuse(what: string): never {
  throw new Error(`the fake compensation order models do not take ${what}`);
}

/** A deep copy: plain objects and lists copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** MongoDB's sort order of BSON types, for the types these rows store. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 4;
  if (typeof value === 'boolean') return 5;
  if (value instanceof Date) return 6;
  if (typeof value === 'object') return 3;
  return refuse(`a sort over ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const byType = typeRank(a) - typeRank(b);
  if (byType !== 0) return byType;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
    return a.toHexString().localeCompare(b.toHexString());
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return Number(a) - Number(b);
  }
  return 0;
}

/** An inclusion projection as text (`'a b c'`): `_id` and the named fields the row stores. */
function project(row: Row, fields: string): Row {
  const names = fields.split(/\s+/).filter(Boolean);
  if (names.some((name) => name.startsWith('-') || name.includes('.'))) {
    refuse(`the projection ${fields}`);
  }
  const answer: Row = { _id: row._id };
  for (const name of names) {
    if (name in row) answer[name] = row[name];
  }
  return answer;
}

/**
 * A run's session. A class instance, so Mongoose passes it through as it is;
 * the reads only check that it is one this store opened.
 */
class FakeCompensationOrderSession {
  active = false;

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.active = true;
    try {
      return await fn();
    } finally {
      this.active = false;
    }
  }

  async endSession(): Promise<void> {
    this.active = false;
  }
}

class FakeReadModel {
  /** The real schema on a Mongoose that never connects: it only casts. */
  private readonly caster: mongoose.Model<Row>;

  constructor(
    readonly name: string,
    schema: Schema,
    private readonly rows: () => Row[],
    private readonly calls: FakeCompensationOrderCall[],
    private readonly failure: Error | null,
  ) {
    this.caster = new mongoose.Mongoose().model<Row>(name, schema);
  }

  findOne(filter: Row, ...rest: unknown[]) {
    if (rest.length > 0) refuse(`findOne with ${rest.length + 1} arguments`);
    return this.query('findOne', [filter], filter, undefined);
  }

  find(filter: Row, projection?: unknown, ...rest: unknown[]) {
    if (rest.length > 0) refuse(`find with ${rest.length + 2} arguments`);
    if (projection !== undefined && typeof projection !== 'string') {
      refuse('a projection that is not text');
    }
    const args = projection === undefined ? [filter] : [filter, projection];
    return this.query('find', args, filter, projection as string | undefined);
  }

  private query(
    method: FakeCompensationOrderCall['method'],
    args: unknown[],
    filter: Row,
    projection: string | undefined,
  ) {
    const call: FakeCompensationOrderCall = {
      model: this.name,
      method,
      args,
      chain: [],
    };
    this.calls.push(call);
    let select = projection;
    let sort: Record<string, 1 | -1> | undefined;
    let lean = false;
    const steps = new Set<string>();
    const step = (name: string) => {
      if (steps.has(name)) refuse(`${name} twice`);
      steps.add(name);
    };
    const builder = {
      select: (fields: unknown) => {
        step('select');
        if (typeof fields !== 'string' || select !== undefined) {
          refuse('this select');
        }
        call.chain.push(['select', fields]);
        select = fields;
        return builder;
      },
      sort: (spec: unknown) => {
        step('sort');
        const entries = Object.entries((spec ?? {}) as Row);
        if (
          entries.length === 0 ||
          entries.some(([, way]) => way !== 1 && way !== -1)
        ) {
          refuse('this sort');
        }
        call.chain.push(['sort', copy(spec)]);
        sort = spec as Record<string, 1 | -1>;
        return builder;
      },
      session: (session: unknown) => {
        step('session');
        if (session === null) {
          call.chain.push(['session', null]);
        } else if (
          session instanceof FakeCompensationOrderSession &&
          session.active
        ) {
          call.chain.push(['session', IN_THE_RUN]);
        } else {
          refuse(
            'a session that is neither null nor an open run of this store',
          );
        }
        return builder;
      },
      lean: (...leanArgs: unknown[]) => {
        step('lean');
        if (leanArgs.length > 0) refuse('lean with arguments');
        call.chain.push(['lean']);
        lean = true;
        return builder;
      },
      then: <A, B>(
        ok: (answer: Row | Row[] | null) => A,
        fail?: (error: unknown) => B,
      ) => {
        call.chain.push(['then']);
        return Promise.resolve()
          .then(() => {
            if (!lean) refuse('a read that is not lean');
            if (this.failure) throw this.failure;
            const cast = this.caster.find(filter).cast(this.caster) as Row;
            let found = this.rows().filter((row) =>
              mongoFilterMatches(row, cast),
            );
            if (sort) {
              const order = Object.entries(sort);
              found = [...found].sort((a, b) => {
                for (const [field, way] of order) {
                  const by = compareValues(a[field], b[field]) * way;
                  if (by !== 0) return by;
                }
                return 0;
              });
            }
            const answers = found.map((row) =>
              copy(select === undefined ? row : project(row, select)),
            );
            return method === 'findOne' ? (answers[0] ?? null) : answers;
          })
          .then(ok, fail);
      },
    };
    return builder;
  }
}

const KINDS: readonly CompensationOrderStore[] = [
  'offers',
  'walletAdjustments',
  'conversions',
  'missionOrders',
];

export class FakeCompensationOrderStore {
  readonly calls: FakeCompensationOrderCall[] = [];
  /** The error every read of a broken store fails with; null for a working store. */
  readonly failure: Error | null;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: { startSession(): Promise<unknown> };
  readonly offerModel: FakeReadModel;
  readonly walletAdjustmentModel: FakeReadModel;
  readonly conversionModel: FakeReadModel;
  readonly missionOrderModel: FakeReadModel;
  private readonly stored: Record<CompensationOrderStore, Row[]> = {
    offers: [],
    walletAdjustments: [],
    conversions: [],
    missionOrders: [],
  };

  private constructor(broken: boolean) {
    this.failure = broken ? new Error(STORE_DOWN) : null;
    this.connection = {
      startSession: async () => new FakeCompensationOrderSession(),
    };
    const model = (
      name: string,
      schema: Schema,
      kind: CompensationOrderStore,
    ) =>
      new FakeReadModel(
        name,
        schema,
        () => this.stored[kind],
        this.calls,
        this.failure,
      );
    this.offerModel = model(Offer.name, OfferSchema, 'offers');
    this.walletAdjustmentModel = model(
      WalletAdjustment.name,
      WalletAdjustmentSchema,
      'walletAdjustments',
    );
    this.conversionModel = model(
      Conversion.name,
      ConversionSchema,
      'conversions',
    );
    this.missionOrderModel = model(
      MissionOrder.name,
      MissionOrderSchema,
      'missionOrders',
    );
  }

  /** A store whose reads answer from the rows stored. */
  static working(): FakeCompensationOrderStore {
    return new FakeCompensationOrderStore(false);
  }

  /** A store whose every read fails when it runs. */
  static broken(): FakeCompensationOrderStore {
    return new FakeCompensationOrderStore(true);
  }

  /** Empties every store and the call log. */
  reset(): void {
    for (const kind of KINDS) this.stored[kind].length = 0;
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, in the order given. */
  insert(kind: CompensationOrderStore, rows: Row[]): void {
    this.stored[kind].push(...rows.map((row) => copy(row)));
  }
}
