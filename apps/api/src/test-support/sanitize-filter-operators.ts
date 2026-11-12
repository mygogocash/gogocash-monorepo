import mongoose from 'mongoose';

import { trustMongoOperators } from '../common/mongo-query';

/**
 * #6198: one row per query operator that the API's own filters send under
 * connection `sanitizeFilter`. Each row builds its filter the way the code
 * does: `mongoose.trusted` (or `trustMongoOperators`) on the operator-only
 * value. Both operator specs use these rows: the unit spec compares the cast
 * filter with sanitizeFilter on and off, and the real-Mongo spec compares the
 * documents each filter selects on a server.
 */

/** Paths of the probe schema, one per schema type the rows filter on. */
export const PROBE_SCHEMA_DEFINITION = {
  label: String,
  status: String,
  amount: Number,
  at: Date,
  owner: mongoose.Schema.Types.ObjectId,
  flag: Boolean,
  tags: [String],
  events: [{ kind: String, at: Date }],
  note: mongoose.Schema.Types.Mixed,
  quantity_used: Number,
  quantity: Number,
} as const;

export const PROBE_OWNER = new mongoose.Types.ObjectId(
  '6720b5c2a1b2c3d4e5f60718',
);
export const PROBE_AT = new Date('2026-11-12T03:00:00.000Z');
const DAY_START = new Date('2026-11-11T17:00:00.000Z');
const DAY_END = new Date('2026-11-12T16:59:59.999Z');

/** The one document every row is matched against. */
export function probeDocument(): Record<string, unknown> {
  return {
    label: 'member',
    status: 'ok',
    amount: 50,
    at: PROBE_AT,
    owner: PROBE_OWNER,
    flag: true,
    tags: ['a', 'b'],
    events: [{ kind: 'click', at: PROBE_AT }],
    note: 'hello',
    quantity_used: 0,
    quantity: 1,
  };
}

export type OperatorRow = {
  /** Shown in the test name. */
  readonly name: string;
  /** Query operators this row proves, as written in the code. */
  readonly operators: readonly string[];
  /** A fresh filter per call: mongoose casts filters in place. */
  readonly filter: () => Record<string, unknown>;
  /** Whether the filter selects the probe document. */
  readonly matchesProbe: boolean;
  /**
   * sanitizeFilter leaves a lone `$eq` alone, trusted or not, so its
   * untrusted twin is not neutralised.
   */
  readonly untrustedIsUnchanged?: boolean;
};

const trusted = <T>(value: T): T => mongoose.trusted(value);

export const OPERATOR_ROWS: readonly OperatorRow[] = [
  {
    name: '$in on a String path',
    operators: ['$in'],
    filter: () => ({ status: trusted({ $in: ['ok', 'other'] }) }),
    matchesProbe: true,
  },
  {
    name: '$nin on a String path',
    operators: ['$nin'],
    filter: () => ({
      status: trusted({ $nin: ['pending_review', 'rejected'] }),
    }),
    matchesProbe: true,
  },
  {
    name: '$ne with a value',
    operators: ['$ne'],
    filter: () => ({ status: trusted({ $ne: 'rejected' }) }),
    matchesProbe: true,
  },
  {
    name: '$ne null on a Mixed path',
    operators: ['$ne'],
    filter: () => ({ note: trusted({ $ne: null }) }),
    matchesProbe: true,
  },
  {
    name: 'a lone $eq',
    operators: ['$eq'],
    filter: () => ({ status: trusted({ $eq: 'ok' }) }),
    matchesProbe: true,
    untrustedIsUnchanged: true,
  },
  {
    name: '$gt and $lt on a Number path',
    operators: ['$gt', '$lt'],
    filter: () => ({ amount: trusted({ $gt: 10, $lt: 100 }) }),
    matchesProbe: true,
  },
  {
    name: '$gte and $lte on a Date path',
    operators: ['$gte', '$lte'],
    filter: () => ({ at: trusted({ $gte: DAY_START, $lte: DAY_END }) }),
    matchesProbe: true,
  },
  {
    name: '$exists true and false',
    operators: ['$exists'],
    filter: () => ({
      note: trusted({ $exists: true }),
      ghost: trusted({ $exists: false }),
    }),
    matchesProbe: true,
  },
  {
    name: '$type on an ObjectId path',
    operators: ['$type'],
    filter: () => ({ owner: trusted({ $type: 'objectId' }) }),
    matchesProbe: true,
  },
  {
    name: '$regex with $options',
    operators: ['$regex', '$options'],
    filter: () => ({ label: trusted({ $regex: '^MEM', $options: 'i' }) }),
    matchesProbe: true,
  },
  {
    name: '$not around a regular expression and around $gt',
    operators: ['$not', '$gt'],
    filter: () => ({
      label: trusted({ $not: /^zzz/ }),
      amount: trusted({ $not: { $gt: 100 } }),
    }),
    matchesProbe: true,
  },
  {
    name: '$elemMatch on a subdocument array',
    operators: ['$elemMatch', '$gte'],
    filter: () => ({
      events: trusted({
        $elemMatch: { kind: 'click', at: { $gte: DAY_START } },
      }),
    }),
    matchesProbe: true,
  },
  {
    name: '$size on an array path',
    operators: ['$size'],
    filter: () => ({ tags: trusted({ $size: 2 }) }),
    matchesProbe: true,
  },
  {
    name: '$mod on a Number path',
    operators: ['$mod'],
    filter: () => ({ amount: trusted({ $mod: [5, 0] }) }),
    matchesProbe: true,
  },
  {
    name: '$expr with its value trusted',
    operators: ['$expr', '$lt'],
    filter: () => ({
      $expr: trusted({ $lt: ['$quantity_used', '$quantity'] }),
    }),
    matchesProbe: true,
  },
  {
    name: '$and with a trusted clause',
    operators: ['$and', '$gte'],
    filter: () => ({
      $and: [{ status: 'ok' }, { amount: trusted({ $gte: 50 }) }],
    }),
    matchesProbe: true,
  },
  {
    name: '$or with a trusted clause',
    operators: ['$or', '$in'],
    filter: () => ({
      $or: [{ status: 'nope' }, { tags: trusted({ $in: ['b'] }) }],
    }),
    matchesProbe: true,
  },
  {
    name: '$nor with a trusted clause',
    operators: ['$nor', '$in'],
    filter: () => ({ $nor: [{ status: trusted({ $in: ['rejected'] }) }] }),
    matchesProbe: true,
  },
  {
    name: 'a spread that copies the mark, as the conversion-status sweep does',
    operators: ['$in', '$ne'],
    filter: () => ({
      status: { ...trusted({ $in: ['ok', 'Ok'] }), $ne: 'rejected' },
    }),
    matchesProbe: true,
  },
  {
    name: 'trustMongoOperators on an operator-only object',
    operators: ['$gte'],
    filter: () => ({ amount: trustMongoOperators({ $gte: 10 }) }),
    matchesProbe: true,
  },
  {
    name: 'a trusted filter that selects nothing',
    operators: ['$in'],
    filter: () => ({ status: trusted({ $in: ['rejected'] }) }),
    matchesProbe: false,
  },
];

/**
 * MongoDB's query operators (https://www.mongodb.com/docs/manual/reference/operator/query/).
 * The unit spec fails when production code writes one of these and no row
 * covers it, so a new operator gets a row before it ships under sanitizeFilter.
 */
export const QUERY_OPERATOR_VOCABULARY: ReadonlySet<string> = new Set([
  '$eq',
  '$gt',
  '$gte',
  '$in',
  '$lt',
  '$lte',
  '$ne',
  '$nin',
  '$and',
  '$not',
  '$nor',
  '$or',
  '$exists',
  '$type',
  '$expr',
  '$jsonSchema',
  '$mod',
  '$regex',
  '$options',
  '$text',
  '$search',
  '$where',
  '$geoIntersects',
  '$geoWithin',
  '$near',
  '$nearSphere',
  '$box',
  '$center',
  '$centerSphere',
  '$geometry',
  '$maxDistance',
  '$minDistance',
  '$polygon',
  '$all',
  '$elemMatch',
  '$size',
  '$bitsAllClear',
  '$bitsAllSet',
  '$bitsAnyClear',
  '$bitsAnySet',
  '$comment',
  '$rand',
  '$sampleRate',
]);

/**
 * A copy of `filter` without any `mongoose.trusted` mark: what the same
 * filter would look like had the code forgotten to trust it.
 */
export function withoutTrustedMarks<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => withoutTrustedMarks(item)) as unknown as T;
  }
  if (value === null || typeof value !== 'object') return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    copy[key] = withoutTrustedMarks((value as Record<string, unknown>)[key]);
  }
  return copy as T;
}
