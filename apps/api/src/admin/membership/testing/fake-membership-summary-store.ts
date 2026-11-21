import { Types } from 'mongoose';

import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { exact } from 'src/offer/testing/exact-command-log';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for what `MongoMembershipSummaryAdapter` holds (#6402
 * Part 21b): the `Membership` model over a `memberships` store and the
 * `GoGoPassBillingEvent` model over a billing ledger. The summary port's
 * contract runs on them in CI; the real MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call, an
 * option, a chain step or a pipeline stage outside that list throws, so an
 * adapter that adds one fails instead of being ignored:
 *
 * - memberships: `countDocuments(filter)`, then `maxTimeMS`, `exec`;
 * - ledger: `aggregate([{ $match }, { $group: { _id: '$<field>' } }],
 *   { maxTimeMS })`, then `exec`; `collection.indexes()`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is
 * a wrong answer, not a refusal: any filter `mongoFilterMatches` reads, and a
 * group of any one field. Values compare as MongoDB compares them: an
 * ObjectId equals only an equal ObjectId, a null in a filter matches a
 * missing field, a range compares two dates or two numbers only, and nothing
 * is cast. A group puts a missing field and a null one under one null `_id`.
 *
 * The ledger is `built` (its default `_id_` index and every index the writer
 * needs, as the migration builds them), `bare` (its `_id_` index alone) or
 * `absent`, in which case the index list fails as MongoDB fails it: code 26,
 * `NamespaceNotFound`. Every call is kept in `calls`, its arguments as exact
 * JSON text in their key order, and each chain step with its arguments.
 */

type Row = Record<string, unknown>;

export const BROKEN_MEMBERSHIP_SUMMARY_STORE_MESSAGE =
  'the membership summary store is down';

export type FakeMembershipSummaryCall = {
  model: 'Membership' | 'GoGoPassBillingEvent';
  method: string;
  /** The call's arguments, as exact JSON text in their key order. */
  args: string;
  /** Each chained step, with its arguments as exact JSON text. */
  chain: Array<[string, string]>;
};

export type FakeLedgerState = 'absent' | 'bare' | 'built';

export type FakeMembershipSummaryStores = {
  membershipModel: unknown;
  ledgerModel: unknown;
  calls: FakeMembershipSummaryCall[];
  clear(): void;
  insert(rows: { memberships?: Row[]; ledger?: Row[] }): void;
  setLedger(state: FakeLedgerState, without?: string): void;
  /** The next index list fails with `error` instead of answering. */
  failNextIndexList(error: unknown): void;
};

const text = (value: unknown) => JSON.stringify(exact(value));

function refuse(what: string): never {
  throw new Error(`fake membership summary store: unsupported ${what}`);
}

function only(options: Row | undefined, allowed: readonly string[]): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) refuse(`option ${key}`);
  }
}

/** Two group keys are one group as MongoDB groups them (no cast). */
function sameKey(a: unknown, b: unknown): boolean {
  if (a === null || b === null) return a === b;
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

/**
 * A query as Mongoose answers it: the listed chain steps, then `exec`, which
 * settles it. A step outside the list throws.
 */
function chained(
  call: FakeMembershipSummaryCall,
  allowed: readonly string[],
  run: () => unknown,
): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  for (const step of allowed) {
    query[step] = (...args: unknown[]) => {
      call.chain.push([step, text(args)]);
      return query;
    };
  }
  query.exec = async () => {
    call.chain.push(['exec', text([])]);
    return run();
  };
  return new Proxy(query, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target)) {
        refuse(`chain step ${key}`);
      }
      return Reflect.get(target, key);
    },
  });
}

/** The index list of a built ledger, as the driver answers it. */
function builtIndexes(without?: string): Row[] {
  return [
    { v: 2, key: { _id: 1 }, name: '_id_' },
    ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.filter(
      (index) => index.name !== without,
    ).map((index) => ({
      v: 2,
      key: { ...index.key },
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: index.partialFilterExpression }
        : {}),
    })),
  ];
}

export function fakeMembershipSummaryStores(): FakeMembershipSummaryStores {
  let memberships: Row[] = [];
  let ledger: Row[] = [];
  let ledgerState: FakeLedgerState = 'built';
  let ledgerWithout: string | undefined;
  let nextIndexFailure: { error: unknown } | undefined;
  const calls: FakeMembershipSummaryCall[] = [];
  const record = (
    model: FakeMembershipSummaryCall['model'],
    method: string,
    args: unknown[],
  ) => {
    const call: FakeMembershipSummaryCall = {
      model,
      method,
      args: text(args),
      chain: [],
    };
    calls.push(call);
    return call;
  };

  const membershipModel = {
    countDocuments(...args: unknown[]) {
      if (args.length !== 1) refuse('countDocuments arguments');
      const [filter] = args as [Row];
      const call = record('Membership', 'countDocuments', args);
      return chained(
        call,
        ['maxTimeMS'],
        () =>
          memberships.filter((row) => mongoFilterMatches(row, filter)).length,
      );
    },
  };

  const ledgerModel = {
    collection: {
      async indexes(...args: unknown[]) {
        record('GoGoPassBillingEvent', 'collection.indexes', args);
        if (args.length !== 0) refuse('indexes arguments');
        if (nextIndexFailure) {
          const { error } = nextIndexFailure;
          nextIndexFailure = undefined;
          throw error;
        }
        if (ledgerState === 'absent') {
          throw Object.assign(
            new Error(`ns does not exist: synthetic.gogopass_billing_events`),
            { code: 26, codeName: 'NamespaceNotFound' },
          );
        }
        return ledgerState === 'bare'
          ? builtIndexes().slice(0, 1)
          : builtIndexes(ledgerWithout);
      },
    },
    aggregate(...args: unknown[]) {
      if (args.length !== 2) refuse('aggregate arguments');
      const [pipeline, options] = args as [Row[], Row];
      only(options, ['maxTimeMS']);
      const call = record('GoGoPassBillingEvent', 'aggregate', args);
      if (!Array.isArray(pipeline) || pipeline.length !== 2) {
        refuse('pipeline');
      }
      const [match, group] = pipeline;
      if (
        Object.keys(match).join() !== '$match' ||
        Object.keys(group).join() !== '$group'
      ) {
        refuse('pipeline stage');
      }
      const spec = group.$group as Row;
      const id = spec._id;
      if (
        Object.keys(spec).join() !== '_id' ||
        typeof id !== 'string' ||
        !id.startsWith('$')
      ) {
        refuse('group');
      }
      const field = id.slice(1);
      return chained(call, [], () => {
        const keys: unknown[] = [];
        for (const row of ledger) {
          if (!mongoFilterMatches(row, match.$match as Row)) continue;
          // As MongoDB: a missing field groups under null.
          const key = row[field] ?? null;
          if (!keys.some((known) => sameKey(known, key))) keys.push(key);
        }
        return keys.map((_id) => ({ _id }));
      });
    },
  };

  return {
    membershipModel,
    ledgerModel,
    calls,
    clear() {
      memberships = [];
      ledger = [];
      ledgerState = 'built';
      ledgerWithout = undefined;
      nextIndexFailure = undefined;
      calls.length = 0;
    },
    insert(rows) {
      memberships = [
        ...memberships,
        ...(rows.memberships ?? []).map((row) => ({ ...row })),
      ];
      if (rows.ledger && rows.ledger.length > 0) {
        if (ledgerState === 'absent') ledgerState = 'bare';
        ledger = [...ledger, ...rows.ledger.map((row) => ({ ...row }))];
      }
    },
    setLedger(state, without) {
      ledgerState = state;
      ledgerWithout = without;
      ledger = [];
    },
    failNextIndexList(error) {
      nextIndexFailure = { error };
    },
  };
}

/** A model whose every read fails, as a store that is down. */
export function brokenMembershipSummaryModel(): unknown {
  const down = () => new Error(BROKEN_MEMBERSHIP_SUMMARY_STORE_MESSAGE);
  const failing = () => {
    const query: Record<string, unknown> = {};
    query.maxTimeMS = () => query;
    query.exec = async () => {
      throw down();
    };
    return query;
  };
  return {
    collection: {
      async indexes() {
        throw down();
      },
    },
    countDocuments: failing,
    aggregate: failing,
  };
}
