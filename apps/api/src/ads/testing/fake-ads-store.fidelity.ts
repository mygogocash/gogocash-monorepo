import { Types } from 'mongoose';

/**
 * One table of permit-store behaviours, each with the answer real MongoDB
 * gives (#6395 Part 5 review 2). `fake-ads-store.fidelity.spec.ts` runs it
 * over the in-memory fake in CI, and `fake-ads-store.fidelity.mongo.spec.ts`
 * runs the same rows over a real replica set (`npm run test:mongo`). So the
 * fake's answers are checked against MongoDB's whenever `test:mongo` runs, not
 * only against themselves. The expected answers were read from MongoDB 8.3.7
 * with the permit schema and its indexes (the #6530 review's probe).
 *
 * Only the shapes the permit adapter sends, or could plausibly send, are
 * here. Not modelled by the fake, so not in the table: Mongoose casting a
 * query value on a typed path (a String, Number or Date path; the fake stays
 * stricter, which can fail a unit test but never passes a wrong one), schema
 * validation on create, the counts an `updateMany` or `updateOne` returns, an
 * array or object as a sort key, a negative or fractional `limit`,
 * `findOneAndUpdate` options other than `returnDocument`, `updateOne` options
 * other than `timestamps: false`, `create` options other than `ordered: true`,
 * and `select()` or `session()` on a query (the fake refuses the last six).
 */

/** A field that is absent from the stored row. */
const MISSING = Symbol('missing');

type Row = Record<string, unknown>;

/** What a store under test offers the table. */
export interface FidelityStore {
  /** The permit model: Mongoose's on MongoDB, `permitModel` on the fake. */
  readonly model: any;
  /**
   * Stores a row as given, as the driver's `insertOne` does: no timestamps
   * or other defaults. A unique fence's refusal rejects.
   */
  insertRaw(row: Row): Promise<void>;
  /** Stores a document in a collection with a unique index on `{a, b}`. */
  insertCompound(doc: Row): Promise<void>;
  /** Every stored permit row, as stored, in insertion order. */
  rows(): Promise<Row[]>;
}

type Filter = Record<string, unknown>;

type Step =
  | { readonly kind: 'count'; readonly filter: Filter }
  | {
      readonly kind: 'find';
      readonly filter: Filter;
      readonly sort?: Record<string, 1 | -1>;
      readonly limit?: number;
    }
  | {
      readonly kind: 'findOne';
      readonly filter: Filter;
      readonly sort?: Record<string, 1 | -1>;
    }
  | {
      readonly kind: 'findOneAndUpdate';
      readonly filter: Filter;
      readonly update: Record<string, unknown>;
      readonly options?: Record<string, unknown>;
    }
  | {
      readonly kind: 'updateMany';
      readonly filter: Filter;
      readonly update: Record<string, unknown>;
    }
  /**
   * Mongoose `updateOne`. Answers each stored row as
   * [permit_id, updatedAt, points_settled_at, points_settled_reason]
   * (see `settleSummary`).
   */
  | {
      readonly kind: 'updateOne';
      readonly filter: Filter;
      readonly update: Record<string, unknown>;
      readonly options?: Record<string, unknown>;
    }
  | { readonly kind: 'compound'; readonly docs: readonly Row[] }
  /** How many permit rows are stored. */
  | { readonly kind: 'stored' }
  /** `typeof updatedAt` of each stored permit row. */
  | { readonly kind: 'timestamps' }
  /**
   * The permit adapter's `issue`: Mongoose `create([...], { ordered: true })`.
   * Answers the create's outcome, the stored rows' field names and, with
   * `thenCount`, a count afterwards.
   */
  | {
      readonly kind: 'create';
      readonly docs: readonly Row[];
      readonly thenCount?: Filter;
    };

type FidelityCase = {
  readonly id: string;
  readonly what: string;
  /** Permit rows stored raw before the step, in order. */
  readonly rows?: readonly Row[];
  readonly step: Step;
  /** Each row's insert: 'ok' or 'E11000:<index>'. Defaults to all 'ok'. */
  readonly inserts?: readonly string[];
  /** The step's answer on MongoDB, as `normalize` writes it. */
  readonly expected: unknown;
};

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = '2026-11-15';
const M = new Types.ObjectId('6550ff000000000000000001');
const O = new Types.ObjectId('6550ff000000000000000002');
const at = (ms: number) => new Date(NOW.getTime() + ms);

function row(overrides: Row = {}): Row {
  return {
    permit_id: 'p',
    user_id: M,
    placement_id: 'daily_bonus',
    status: 'consumed',
    day_key: DAY,
    expires_at: at(15 * 60_000),
    ...overrides,
  };
}

const count = (filter: Filter): Step => ({ kind: 'count', filter });
const MINUTE = 60_000;
/**
 * The settlement sweep's read (`findUnsettled`): strictly after the cursor
 * (`updatedAt`, `permit_id`) and strictly before `before`.
 */
const unsettled = (
  after: { updatedAt: Date; permitId: string },
  before: Date,
): Filter => ({
  status: 'consumed',
  points_settled_at: null,
  point_idempotency_key: { $type: 'string', $gt: '' },
  updatedAt: { $lt: before },
  $or: [
    { updatedAt: { $gt: after.updatedAt } },
    { updatedAt: after.updatedAt, permit_id: { $gt: after.permitId } },
  ],
});
/** The sweep's first read starts here: its cursor at `at(-60 * MINUTE)`. */
const SWEEP_START = { updatedAt: at(-60 * MINUTE), permitId: '' };
/** The settle mark (`markSettled`) of permit `p`. */
const settleP = {
  kind: 'updateOne',
  filter: { permit_id: 'p', status: 'consumed', points_settled_at: null },
  update: { $set: { points_settled_at: NOW } },
  options: { timestamps: false },
} as const;
/** The settle mark of permit `p` with a final's reason (#9046 review). */
const settlePWithReason = {
  ...settleP,
  update: {
    $set: { points_settled_at: NOW, points_settled_reason: 'member_merged' },
  },
} as const;
const SWEEP_ROWS: readonly Row[] = [
  row({
    permit_id: 'b',
    point_idempotency_key: 'k-b',
    updatedAt: at(-30 * MINUTE),
  }),
  row({
    permit_id: 'a',
    point_idempotency_key: 'k-a',
    points_settled_at: null,
    updatedAt: at(-50 * MINUTE),
  }),
  row({
    permit_id: 'c',
    point_idempotency_key: 'k-c',
    updatedAt: at(-20 * MINUTE),
  }),
  row({
    permit_id: 'at-after',
    point_idempotency_key: 'k-lo',
    updatedAt: at(-60 * MINUTE),
  }),
  row({
    permit_id: 'at-before',
    point_idempotency_key: 'k-hi',
    updatedAt: at(-10 * MINUTE),
  }),
  row({
    permit_id: 'settled',
    point_idempotency_key: 'k-s',
    points_settled_at: at(-1),
    updatedAt: at(-40 * MINUTE),
  }),
  row({ permit_id: 'no-key', updatedAt: at(-40 * MINUTE) }),
  row({
    permit_id: 'null-key',
    point_idempotency_key: null,
    updatedAt: at(-40 * MINUTE),
  }),
  row({
    permit_id: 'empty-key',
    point_idempotency_key: '',
    updatedAt: at(-40 * MINUTE),
  }),
  row({
    permit_id: 'number-key',
    point_idempotency_key: 5,
    updatedAt: at(-40 * MINUTE),
  }),
  row({
    permit_id: 'issued',
    status: 'issued',
    point_idempotency_key: 'k-i',
    updatedAt: at(-40 * MINUTE),
  }),
  row({ permit_id: 'no-updated-at', point_idempotency_key: 'k-n' }),
];
const issuedToConsumed = {
  filter: { permit_id: 'p', status: 'issued' },
  update: { $set: { status: 'consumed' } },
};

const FIDELITY_CASES: readonly FidelityCase[] = [
  // The Mixed `user_id` path: MongoDB never casts (#6530).
  {
    id: 'EQ1',
    what: 'user_id ObjectId matches an equal ObjectId',
    rows: [row()],
    step: count({ user_id: M }),
    expected: 1,
  },
  {
    id: 'EQ2',
    what: 'user_id ObjectId never matches its hex string',
    rows: [row()],
    step: count({ user_id: M.toHexString() }),
    expected: 0,
  },
  {
    id: 'EQ3',
    what: 'user_id hex string never matches an ObjectId',
    rows: [row({ user_id: M.toHexString() })],
    step: count({ user_id: M }),
    expected: 0,
  },
  {
    id: 'EQ4',
    what: 'user_id hex string matches the same string',
    rows: [row({ user_id: M.toHexString() })],
    step: count({ user_id: M.toHexString() }),
    expected: 1,
  },
  {
    id: 'EQ8',
    what: '$in with the hex string never matches an ObjectId',
    rows: [row()],
    step: count({ user_id: { $in: [M.toHexString()] } }),
    expected: 0,
  },
  {
    id: 'EQ9',
    what: '$in with an equal ObjectId matches',
    rows: [row()],
    step: count({ user_id: { $in: [M] } }),
    expected: 1,
  },
  {
    id: 'EQ10',
    what: '$ne the hex string still matches the ObjectId row',
    rows: [row()],
    step: count({ user_id: { $ne: M.toHexString() } }),
    expected: 1,
  },
  {
    id: 'EQ12',
    what: '$eq with another instance of an equal ObjectId matches',
    rows: [row()],
    step: count({ user_id: { $eq: new Types.ObjectId(M.toHexString()) } }),
    expected: 1,
  },

  // Dates, the expiry boundary, and range compares across types.
  {
    id: 'DT1',
    what: 'expires_at = now is not $gt now',
    rows: [row({ expires_at: NOW })],
    step: count({ expires_at: { $gt: NOW } }),
    expected: 0,
  },
  {
    id: 'DT2',
    what: 'expires_at = now is $lte now',
    rows: [row({ expires_at: NOW })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 1,
  },
  {
    id: 'DT3',
    what: 'expires_at = now + 1 ms is $gt now',
    rows: [row({ expires_at: at(1) })],
    step: count({ expires_at: { $gt: NOW } }),
    expected: 1,
  },
  {
    id: 'DT4',
    what: 'expires_at = now + 1 ms is not $lte now',
    rows: [row({ expires_at: at(1) })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 0,
  },
  {
    id: 'DT5',
    what: 'expires_at = now - 1 ms is $lte now',
    rows: [row({ expires_at: at(-1) })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 1,
  },
  {
    id: 'DT6',
    what: 'a missing expires_at is not $lte a date',
    rows: [row({ expires_at: MISSING })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 0,
  },
  {
    id: 'DT7',
    what: 'a null expires_at is not $lte a date',
    rows: [row({ expires_at: null })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 0,
  },
  {
    id: 'DT8',
    what: 'a null expires_at is not $gt a date',
    rows: [row({ expires_at: null })],
    step: count({ expires_at: { $gt: NOW } }),
    expected: 0,
  },
  {
    id: 'DT10',
    what: 'expires_at stored as epoch milliseconds is not $lte a date',
    rows: [row({ expires_at: at(-1).getTime() })],
    step: count({ expires_at: { $lte: NOW } }),
    expected: 0,
  },
  {
    id: 'DT11',
    what: 'a date equals an equal date',
    rows: [row({ expires_at: NOW })],
    step: count({ expires_at: new Date(NOW.getTime()) }),
    expected: 1,
  },
  {
    id: 'DT12',
    what: 'expires_at = now is $gte now',
    rows: [row({ expires_at: NOW })],
    step: count({ expires_at: { $gte: NOW } }),
    expected: 1,
  },
  {
    id: 'DT13',
    what: 'expires_at = now is not $lt now',
    rows: [row({ expires_at: NOW })],
    step: count({ expires_at: { $lt: NOW } }),
    expected: 0,
  },

  // A missing field against null.
  {
    id: 'NL1',
    what: '{grant_key: null} matches a missing grant_key',
    rows: [row()],
    step: count({ grant_key: null }),
    expected: 1,
  },
  {
    id: 'NL2',
    what: '{grant_key: null} matches a null grant_key',
    rows: [row({ grant_key: null })],
    step: count({ grant_key: null }),
    expected: 1,
  },
  {
    id: 'NL3',
    what: '$exists: false does not match a null grant_key',
    rows: [row({ grant_key: null })],
    step: count({ grant_key: { $exists: false } }),
    expected: 0,
  },
  {
    id: 'NL4',
    what: '$exists: false matches a missing grant_key',
    rows: [row()],
    step: count({ grant_key: { $exists: false } }),
    expected: 1,
  },
  {
    id: 'NL5',
    what: '$in [null] matches a missing grant_key',
    rows: [row()],
    step: count({ grant_key: { $in: [null] } }),
    expected: 1,
  },
  {
    id: 'NL6',
    what: '$ne null does not match a missing grant_key',
    rows: [row()],
    step: count({ grant_key: { $ne: null } }),
    expected: 0,
  },
  {
    id: 'NL7',
    what: '$ne null matches a string grant_key',
    rows: [row({ grant_key: 'x' })],
    step: count({ grant_key: { $ne: null } }),
    expected: 1,
  },
  {
    id: 'NL8',
    what: '$ne a string matches a missing grant_key',
    rows: [row()],
    step: count({ grant_key: { $ne: 'x' } }),
    expected: 1,
  },
  {
    id: 'NL10',
    what: '$eq null matches a missing grant_key',
    rows: [row()],
    step: count({ grant_key: { $eq: null } }),
    expected: 1,
  },
  {
    id: 'NL11',
    what: '$ne a string matches a null grant_key',
    rows: [row({ grant_key: null })],
    step: count({ grant_key: { $ne: 'x' } }),
    expected: 1,
  },
  {
    id: 'UND1',
    what: '{user_id: undefined} matches a null and a missing user_id, not an ObjectId',
    rows: [
      row({ permit_id: 'a' }),
      row({ permit_id: 'b', user_id: MISSING }),
      row({ permit_id: 'c', user_id: null }),
    ],
    step: count({ user_id: undefined }),
    expected: 2,
  },
  {
    id: 'UND2',
    what: 'the day_key count with an undefined member counts no member',
    rows: [row({ permit_id: 'a' }), row({ permit_id: 'b', user_id: O })],
    step: count({ user_id: undefined, status: 'consumed', day_key: DAY }),
    expected: 0,
  },

  // The adapter's own read shapes.
  {
    id: 'IN1',
    what: '$in with null matches a missing field: grant keys and consumed',
    rows: [
      row({ permit_id: 'a', grant_key: 'ga' }),
      row({ permit_id: 'b', status: 'issued', grant_key: 'gb' }),
      row({ permit_id: 'c' }),
    ],
    step: {
      kind: 'find',
      filter: { grant_key: { $in: ['ga', 'gb', null] }, status: 'consumed' },
      sort: { permit_id: 1 },
    },
    expected: ['a', 'c'],
  },
  {
    id: 'IN2',
    what: '$in [] matches nothing',
    rows: [row({ grant_key: 'ga' })],
    step: count({ grant_key: { $in: [] } }),
    expected: 0,
  },
  {
    id: 'CNT1',
    what: 'the day_key count: one member, consumed, one Bangkok day',
    rows: [
      row({ permit_id: 'a' }),
      row({ permit_id: 'b', status: 'issued' }),
      row({ permit_id: 'c', status: 'expired' }),
      row({ permit_id: 'd', user_id: O }),
      row({ permit_id: 'e', day_key: '2026-11-14' }),
    ],
    step: count({ user_id: M, status: 'consumed', day_key: DAY }),
    expected: 1,
  },

  // Sort order: by BSON type first (missing and null lowest), then within a type.
  {
    id: 'SO1',
    what: 'updatedAt descending puts a missing updatedAt last',
    rows: [
      row({ permit_id: 'A', updatedAt: at(-3) }),
      row({ permit_id: 'B', updatedAt: MISSING }),
      row({ permit_id: 'C', updatedAt: at(-1) }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: -1 } },
    expected: ['C', 'A', 'B'],
  },
  {
    id: 'SO2',
    what: 'updatedAt ascending puts a missing updatedAt first',
    rows: [
      row({ permit_id: 'A', updatedAt: at(-3) }),
      row({ permit_id: 'B', updatedAt: MISSING }),
      row({ permit_id: 'C', updatedAt: at(-1) }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: 1 } },
    expected: ['B', 'A', 'C'],
  },
  {
    id: 'SO4',
    what: 'updatedAt descending puts a null updatedAt after a date',
    rows: [
      row({ permit_id: 'A', updatedAt: null }),
      row({ permit_id: 'B', updatedAt: NOW }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: -1 } },
    expected: ['B', 'A'],
  },
  {
    id: 'SO5',
    what: 'findLastGranted shape: a dated row wins over one with no updatedAt',
    rows: [
      row({ permit_id: 'B', updatedAt: MISSING, points_settled_at: NOW }),
      row({ permit_id: 'A', updatedAt: at(-3), points_settled_at: NOW }),
    ],
    step: {
      kind: 'findOne',
      filter: {
        user_id: M,
        status: 'consumed',
        points_settled_at: { $ne: null },
        points_settled_reason: { $in: [null, 'double_reversal_unverified'] },
      },
      sort: { updatedAt: -1 },
    },
    expected: 'A',
  },
  {
    id: 'SO5b',
    what: 'findLastGranted shape: a settle mark is needed (not missing, not null), and a reason other than the paid one excludes',
    rows: [
      row({ permit_id: 'A', updatedAt: at(-6), points_settled_at: NOW }),
      row({
        permit_id: 'B',
        updatedAt: at(-5),
        points_settled_at: NOW,
        points_settled_reason: null,
      }),
      row({
        permit_id: 'C',
        updatedAt: at(-4),
        points_settled_at: NOW,
        points_settled_reason: 'double_reversal_unverified',
      }),
      row({
        permit_id: 'D',
        updatedAt: at(-3),
        points_settled_at: NOW,
        points_settled_reason: 'member_closed',
      }),
      row({ permit_id: 'E', updatedAt: at(-2), points_settled_at: null }),
      row({ permit_id: 'F', updatedAt: at(-1) }),
    ],
    step: {
      kind: 'find',
      filter: {
        user_id: M,
        status: 'consumed',
        points_settled_at: { $ne: null },
        points_settled_reason: { $in: [null, 'double_reversal_unverified'] },
      },
      sort: { updatedAt: -1 },
    },
    expected: ['C', 'B', 'A'],
  },
  {
    id: 'SO6',
    what: 'updatedAt descending ranks a date above a string',
    rows: [
      row({ permit_id: 'A', updatedAt: '2030-01-01' }),
      row({ permit_id: 'B', updatedAt: NOW }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: -1 } },
    expected: ['B', 'A'],
  },
  {
    id: 'SO7',
    what: 'strings sort by UTF-8 bytes, not UTF-16 code units',
    rows: [
      row({ permit_id: '�', user_id: O }),
      row({ permit_id: '\u{1F600}' }),
    ],
    step: { kind: 'find', filter: {}, sort: { permit_id: 1 } },
    expected: ['�', '\u{1F600}'],
  },

  // findOneAndUpdate: which document comes back, and what is stored.
  {
    id: 'FU1',
    what: "returnDocument 'after' answers the document after the write",
    rows: [row({ status: 'issued' })],
    step: {
      kind: 'findOneAndUpdate',
      ...issuedToConsumed,
      options: { returnDocument: 'after' },
    },
    expected: {
      returned: { permit_id: 'p', status: 'consumed' },
      rows: [['p', 'consumed']],
    },
  },
  {
    id: 'FU2',
    what: "returnDocument 'before' answers the document before the write",
    rows: [row({ status: 'issued' })],
    step: {
      kind: 'findOneAndUpdate',
      ...issuedToConsumed,
      options: { returnDocument: 'before' },
    },
    expected: {
      returned: { permit_id: 'p', status: 'issued' },
      rows: [['p', 'consumed']],
    },
  },
  {
    id: 'FU3',
    what: 'no options: Mongoose answers the document before the write',
    rows: [row({ status: 'issued' })],
    step: { kind: 'findOneAndUpdate', ...issuedToConsumed },
    expected: {
      returned: { permit_id: 'p', status: 'issued' },
      rows: [['p', 'consumed']],
    },
  },
  {
    id: 'FU5',
    what: 'no match answers null and writes nothing',
    rows: [row({ status: 'consumed' })],
    step: {
      kind: 'findOneAndUpdate',
      ...issuedToConsumed,
      options: { returnDocument: 'after' },
    },
    expected: { returned: null, rows: [['p', 'consumed']] },
  },
  {
    id: 'FU6',
    what: 'a write into a unique fence is refused and changes nothing',
    rows: [
      row({ permit_id: 'first', user_id: O, ssv_transaction_id: 'tx' }),
      row({ status: 'issued' }),
    ],
    step: {
      kind: 'findOneAndUpdate',
      filter: { permit_id: 'p', status: 'issued' },
      update: { $set: { status: 'consumed', ssv_transaction_id: 'tx' } },
      options: { returnDocument: 'after' },
    },
    expected: {
      thrown: 'E11000:uniq_rewarded_ad_ssv_transaction_id',
      rows: [
        ['first', 'consumed', 'tx'],
        ['p', 'issued'],
      ],
    },
  },
  {
    id: 'FU8',
    what: '$set of an undefined value leaves the stored value as it is (Mongoose drops it)',
    rows: [row({ status: 'issued', ssv_transaction_id: 'x' })],
    step: {
      kind: 'findOneAndUpdate',
      filter: { permit_id: 'p' },
      update: { $set: { status: 'consumed', ssv_transaction_id: undefined } },
      options: { returnDocument: 'after' },
    },
    expected: {
      returned: { permit_id: 'p', status: 'consumed', ssv_transaction_id: 'x' },
      rows: [['p', 'consumed', 'x']],
    },
  },

  // updateMany: the expireStale shape over the boundary.
  {
    id: 'UM2',
    what: 'expireStale shape expires only this member issued rows at or before now',
    rows: [
      row({ permit_id: 'eq', status: 'issued', expires_at: NOW }),
      row({
        permit_id: 'later',
        status: 'issued',
        user_id: new Types.ObjectId(),
        expires_at: at(1),
      }),
      row({ permit_id: 'used', status: 'consumed', expires_at: at(-1) }),
      row({
        permit_id: 'other',
        status: 'issued',
        user_id: O,
        expires_at: at(-1),
      }),
    ],
    step: {
      kind: 'updateMany',
      filter: { user_id: M, status: 'issued', expires_at: { $lte: NOW } },
      update: { $set: { status: 'expired' } },
    },
    expected: [
      ['eq', 'expired'],
      ['later', 'issued'],
      ['used', 'consumed'],
      ['other', 'issued'],
    ],
  },

  // The unique fences, as rows are stored in order.
  {
    id: 'UQ1',
    what: 'permit_id taken',
    rows: [
      row({ permit_id: 'x', status: 'expired' }),
      row({ permit_id: 'x', user_id: O, status: 'expired' }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_permit_id'],
    expected: 1,
  },
  {
    id: 'UQ2',
    what: 'issued per member: an ObjectId and its hex string are two members',
    rows: [
      row({ permit_id: 'a', status: 'issued' }),
      row({ permit_id: 'b', status: 'issued', user_id: M.toHexString() }),
    ],
    step: { kind: 'stored' },
    expected: 2,
  },
  {
    id: 'UQ3',
    what: 'issued per member: two rows without a user_id clash',
    rows: [
      row({ permit_id: 'a', status: 'issued', user_id: MISSING }),
      row({ permit_id: 'b', status: 'issued', user_id: MISSING }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_issued_permit_per_user'],
    expected: 1,
  },
  {
    id: 'UQ4',
    what: 'issued per member: a null user_id, then a missing one, clash',
    rows: [
      row({ permit_id: 'a', status: 'issued', user_id: null }),
      row({ permit_id: 'b', status: 'issued', user_id: MISSING }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_issued_permit_per_user'],
    expected: 1,
  },
  {
    id: 'UQ5',
    what: 'issued per member: a missing user_id, then a null one, clash',
    rows: [
      row({ permit_id: 'a', status: 'issued', user_id: MISSING }),
      row({ permit_id: 'b', status: 'issued', user_id: null }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_issued_permit_per_user'],
    expected: 1,
  },
  {
    id: 'UQ6',
    what: 'issued per member: a consumed row does not hold the fence',
    rows: [row({ permit_id: 'a' }), row({ permit_id: 'b', status: 'issued' })],
    step: { kind: 'stored' },
    expected: 2,
  },
  {
    id: 'UQ7',
    what: 'an empty ssv_transaction_id is outside its fence',
    rows: [
      row({ permit_id: 'a', ssv_transaction_id: '' }),
      row({ permit_id: 'b', ssv_transaction_id: '' }),
    ],
    step: { kind: 'stored' },
    expected: 2,
  },
  {
    id: 'UQ9',
    what: 'one permit per SSV transaction',
    rows: [
      row({ permit_id: 'a', ssv_transaction_id: 'tx' }),
      row({ permit_id: 'b', ssv_transaction_id: 'tx' }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_ssv_transaction_id'],
    expected: 1,
  },
  {
    id: 'UQ10',
    what: 'permit_id: a null one, then a missing one, clash',
    rows: [
      row({ permit_id: null, status: 'expired' }),
      row({ permit_id: MISSING, status: 'expired' }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_permit_id'],
    expected: 1,
  },
  {
    id: 'UQ11',
    what: 'permit_id: two missing ones clash',
    rows: [
      row({ permit_id: MISSING, status: 'expired' }),
      row({ permit_id: MISSING, status: 'expired' }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_permit_id'],
    expected: 1,
  },
  {
    id: 'UQ12',
    what: 'one consumed permit per grant',
    rows: [
      row({ permit_id: 'a', grant_key: 'g' }),
      row({ permit_id: 'b', grant_key: 'g' }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_consumed_grant'],
    expected: 1,
  },
  {
    id: 'UQ13',
    what: 'an issued permit for a consumed grant is outside the grant fence',
    rows: [
      row({ permit_id: 'a', grant_key: 'g' }),
      row({ permit_id: 'b', status: 'issued', grant_key: 'g' }),
    ],
    step: { kind: 'stored' },
    expected: 2,
  },
  {
    id: 'UQ14',
    what: 'an empty grant_key is outside the grant fence',
    rows: [
      row({ permit_id: 'a', grant_key: '' }),
      row({ permit_id: 'b', grant_key: '' }),
    ],
    step: { kind: 'stored' },
    expected: 2,
  },
  {
    id: 'UQ16',
    what: 'issued per member: two instances of an equal ObjectId clash',
    rows: [
      row({ permit_id: 'a', status: 'issued' }),
      row({
        permit_id: 'b',
        status: 'issued',
        user_id: new Types.ObjectId(M.toHexString()),
      }),
    ],
    step: { kind: 'stored' },
    inserts: ['ok', 'E11000:uniq_rewarded_ad_issued_permit_per_user'],
    expected: 1,
  },

  // A compound unique index: a missing key part counts as null.
  {
    id: 'CQ1',
    what: 'compound {a, b}: (1, missing) twice clash',
    step: { kind: 'compound', docs: [{ a: 1 }, { a: 1 }] },
    expected: ['ok', 'E11000:uniq_ab'],
  },
  {
    id: 'CQ2',
    what: 'compound {a, b}: (1, null) then (1, missing) clash',
    step: { kind: 'compound', docs: [{ a: 1, b: null }, { a: 1 }] },
    expected: ['ok', 'E11000:uniq_ab'],
  },
  {
    id: 'CQ3',
    what: 'compound {a, b}: (1, missing) then (1, null) clash',
    step: { kind: 'compound', docs: [{ a: 1 }, { a: 1, b: null }] },
    expected: ['ok', 'E11000:uniq_ab'],
  },

  // A raw insert stores no timestamps (the contract harness's store()).
  {
    id: 'TS1',
    what: 'a row stored raw has no updatedAt',
    rows: [row()],
    step: { kind: 'timestamps' },
    expected: ['undefined'],
  },
  // The driver stores an undefined value as null; Mongoose's create drops it.
  {
    id: 'A1',
    what: 'a raw insert stores an undefined value as null, so $exists: true matches it',
    rows: [row({ grant_key: undefined })],
    step: count({ grant_key: { $exists: true } }),
    expected: 1,
  },
  {
    id: 'A1b',
    what: 'a raw insert of an undefined value matches {grant_key: null}',
    rows: [row({ grant_key: undefined })],
    step: count({ grant_key: null }),
    expected: 1,
  },
  {
    id: 'A5',
    what: 'issue shape: create leaves out a field whose value is undefined',
    step: {
      kind: 'create',
      docs: [row({ status: 'issued', reward_points: undefined })],
    },
    expected: {
      outcome: 'ok',
      rows: [
        [
          'day_key',
          'expires_at',
          'permit_id',
          'placement_id',
          'status',
          'user_id',
        ],
      ],
    },
  },
  {
    id: 'A5b',
    what: 'issue shape: after create, $exists: false matches the left-out field',
    step: {
      kind: 'create',
      docs: [row({ status: 'issued', reward_points: undefined })],
      thenCount: { reward_points: { $exists: false } },
    },
    expected: {
      outcome: 'ok',
      rows: [
        [
          'day_key',
          'expires_at',
          'permit_id',
          'placement_id',
          'status',
          'user_id',
        ],
      ],
      count: 1,
    },
  },
  {
    id: 'A6',
    what: 'issue shape: a second issued permit for the member is refused by its fence',
    rows: [row({ permit_id: 'first', status: 'issued' })],
    step: { kind: 'create', docs: [row({ status: 'issued' })] },
    expected: {
      outcome: 'E11000:uniq_rewarded_ad_issued_permit_per_user',
      rows: [
        [
          'day_key',
          'expires_at',
          'permit_id',
          'placement_id',
          'status',
          'user_id',
        ],
      ],
    },
  },
  // Booleans in the sort order, and false before true.
  {
    id: 'A8',
    what: 'updatedAt descending across types: Date, boolean, ObjectId, string, number, null',
    rows: [
      row({ permit_id: 'bool', updatedAt: true }),
      row({ permit_id: 'date', updatedAt: NOW }),
      row({ permit_id: 'num', updatedAt: 5 }),
      row({ permit_id: 'str', updatedAt: 'z' }),
      row({ permit_id: 'nul', updatedAt: null }),
      row({
        permit_id: 'oid',
        updatedAt: new Types.ObjectId('6550ff000000000000000009'),
      }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: -1 } },
    expected: ['date', 'bool', 'oid', 'str', 'num', 'nul'],
  },
  {
    id: 'A8b',
    what: 'updatedAt ascending puts false before true',
    rows: [
      row({ permit_id: 't', updatedAt: true }),
      row({ permit_id: 'f', updatedAt: false }),
    ],
    step: { kind: 'find', filter: {}, sort: { updatedAt: 1 } },
    expected: ['f', 't'],
  },

  // The settlement sweep: its read and its settle mark.
  {
    id: 'ST1',
    what: 'findUnsettled shape: consumed, no settle time, a non-empty string key, after the cursor (a tie on its updatedAt with any permit_id), updatedAt strictly before the end, oldest first',
    rows: SWEEP_ROWS,
    step: {
      kind: 'find',
      filter: unsettled(SWEEP_START, at(-10 * MINUTE)),
      sort: { updatedAt: 1, permit_id: 1 },
    },
    expected: ['at-after', 'a', 'b', 'c'],
  },
  {
    id: 'ST2',
    what: 'findUnsettled shape with a limit answers the oldest rows only',
    rows: SWEEP_ROWS,
    step: {
      kind: 'find',
      filter: unsettled(SWEEP_START, at(-10 * MINUTE)),
      sort: { updatedAt: 1, permit_id: 1 },
      limit: 2,
    },
    expected: ['at-after', 'a'],
  },
  {
    id: 'ST3',
    what: 'a limit of 0 is no limit at all, so the adapter answers a limit under 1 itself',
    rows: SWEEP_ROWS,
    step: {
      kind: 'find',
      filter: unsettled(SWEEP_START, at(-10 * MINUTE)),
      sort: { updatedAt: 1, permit_id: 1 },
      limit: 0,
    },
    expected: ['at-after', 'a', 'b', 'c'],
  },
  {
    id: 'ST4',
    what: 'points_settled_at: null matches a missing and a null settle time, never a date',
    rows: [
      row({ permit_id: 'missing' }),
      row({ permit_id: 'null', points_settled_at: null }),
      row({ permit_id: 'dated', points_settled_at: NOW }),
    ],
    step: count({ points_settled_at: null }),
    expected: 2,
  },
  {
    id: 'ST5',
    what: 'markSettled shape: updateOne with timestamps: false sets the settle time and keeps updatedAt',
    rows: [
      row({ permit_id: 'p', updatedAt: at(-5 * MINUTE) }),
      row({ permit_id: 'q', updatedAt: at(-6 * MINUTE) }),
    ],
    step: settleP,
    expected: [
      ['p', at(-5 * MINUTE).toISOString(), NOW.toISOString(), 'missing'],
      ['q', at(-6 * MINUTE).toISOString(), 'missing', 'missing'],
    ],
  },
  {
    id: 'ST6',
    what: 'markSettled shape: a settle time already stored stays',
    rows: [
      row({
        permit_id: 'p',
        points_settled_at: at(-1),
        updatedAt: at(-5 * MINUTE),
      }),
    ],
    step: settleP,
    expected: [
      ['p', at(-5 * MINUTE).toISOString(), at(-1).toISOString(), 'missing'],
    ],
  },
  {
    id: 'ST7',
    what: 'markSettled shape: an issued permit is never marked',
    rows: [
      row({ permit_id: 'p', status: 'issued', updatedAt: at(-5 * MINUTE) }),
    ],
    step: settleP,
    expected: [['p', at(-5 * MINUTE).toISOString(), 'missing', 'missing']],
  },
  {
    id: 'ST8',
    what: 'findUnsettled shape after a cursor: a tie on its updatedAt resumes after its permit_id; an earlier updatedAt never, whatever its permit_id',
    rows: [
      row({
        permit_id: 't-b',
        point_idempotency_key: 'k-tb',
        updatedAt: at(-30 * MINUTE),
      }),
      row({
        permit_id: 'zz-earlier',
        point_idempotency_key: 'k-e',
        updatedAt: at(-31 * MINUTE),
      }),
      row({
        permit_id: 't-c',
        point_idempotency_key: 'k-tc',
        updatedAt: at(-30 * MINUTE),
      }),
      row({
        permit_id: 'a-later',
        point_idempotency_key: 'k-l',
        updatedAt: at(-29 * MINUTE),
      }),
      row({
        permit_id: 't-a',
        point_idempotency_key: 'k-ta',
        updatedAt: at(-30 * MINUTE),
      }),
    ],
    step: {
      kind: 'find',
      filter: unsettled(
        { updatedAt: at(-30 * MINUTE), permitId: 't-b' },
        at(-10 * MINUTE),
      ),
      sort: { updatedAt: 1, permit_id: 1 },
    },
    expected: ['t-c', 'a-later'],
  },
  {
    id: 'ST9',
    what: "markSettled shape with a final's reason: both are set in one write, and updatedAt stays",
    rows: [row({ permit_id: 'p', updatedAt: at(-5 * MINUTE) })],
    step: settlePWithReason,
    expected: [
      ['p', at(-5 * MINUTE).toISOString(), NOW.toISOString(), 'member_merged'],
    ],
  },
  {
    id: 'ST10',
    what: 'markSettled shape with a reason: a permit already marked keeps its first time and reason',
    rows: [
      row({
        permit_id: 'p',
        points_settled_at: at(-1),
        points_settled_reason: 'key_conflict',
        updatedAt: at(-5 * MINUTE),
      }),
    ],
    step: settlePWithReason,
    expected: [
      [
        'p',
        at(-5 * MINUTE).toISOString(),
        at(-1).toISOString(),
        'key_conflict',
      ],
    ],
  },
];

const RETURNED_FIELDS = ['permit_id', 'status', 'ssv_transaction_id'];
const STORE_ONLY = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

/**
 * A stored row's field names, without the store's own. A key that holds
 * `undefined` counts: MongoDB never stores one, so neither may the fake.
 */
function fieldNames(doc: Row): string[] {
  return Object.keys(doc)
    .filter((key) => !STORE_ONLY.has(key))
    .sort();
}

/** A time as the table compares it: ISO, null, or 'missing'. */
function stamp(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value === undefined ? 'missing' : value;
}

/**
 * A stored row after a settle mark: [permit_id, updatedAt, settle time,
 * reason].
 */
function settleSummary(doc: Row): unknown[] {
  return [
    doc.permit_id,
    stamp(doc.updatedAt),
    stamp(doc.points_settled_at),
    stamp(doc.points_settled_reason),
  ];
}

/** A stored row as the table compares it: [permit_id, status, ssv?]. */
function rowSummary(doc: Row): unknown[] {
  const summary: unknown[] = [doc.permit_id, doc.status];
  if (doc.ssv_transaction_id !== undefined)
    summary.push(doc.ssv_transaction_id);
  return summary;
}

function plain(doc: unknown): Row | null {
  if (doc === null || doc === undefined) return null;
  const toObject = (doc as { toObject?: () => Row }).toObject;
  return typeof toObject === 'function' ? toObject.call(doc) : (doc as Row);
}

function returnedSummary(doc: unknown): Row | null {
  const value = plain(doc);
  if (!value) return null;
  const out: Row = {};
  for (const field of RETURNED_FIELDS) {
    if (value[field] !== undefined) out[field] = value[field];
  }
  return out;
}

function errorCode(error: unknown): string {
  const e = error as { code?: number; message?: string };
  if (e?.code === 11000) {
    const index = /index: (\S+)/.exec(e.message ?? '');
    return `E11000:${index ? index[1] : '?'}`;
  }
  return 'error';
}

function withoutMissing(source: Row): Row {
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== MISSING),
  );
}

/** Stores the case's rows; each insert's outcome, in order. */
async function storeRows(
  store: FidelityStore,
  rows: readonly Row[],
): Promise<string[]> {
  const outcomes: string[] = [];
  for (const source of rows) {
    try {
      await store.insertRaw(withoutMissing(source));
      outcomes.push('ok');
    } catch (error) {
      outcomes.push(errorCode(error));
    }
  }
  return outcomes;
}

async function runStep(store: FidelityStore, step: Step): Promise<unknown> {
  const model = store.model;
  switch (step.kind) {
    case 'count':
      return await model.countDocuments(step.filter);
    case 'find': {
      const query = model.find(step.filter).sort(step.sort ?? {});
      if (step.limit !== undefined) query.limit(step.limit);
      const found = (await query.lean().exec()) as Row[];
      return found.map((doc) => doc.permit_id);
    }
    case 'findOne': {
      const found = plain(
        await model
          .findOne(step.filter)
          .sort(step.sort ?? {})
          .exec(),
      );
      return found ? found.permit_id : null;
    }
    case 'findOneAndUpdate': {
      try {
        const returned = await model
          .findOneAndUpdate(step.filter, step.update, step.options)
          .exec();
        return {
          returned: returnedSummary(returned),
          rows: (await store.rows()).map(rowSummary),
        };
      } catch (error) {
        return {
          thrown: errorCode(error),
          rows: (await store.rows()).map(rowSummary),
        };
      }
    }
    case 'updateMany':
      await model.updateMany(step.filter, step.update).exec();
      return (await store.rows()).map(rowSummary);
    case 'updateOne':
      await model.updateOne(step.filter, step.update, step.options).exec();
      return (await store.rows()).map(settleSummary);
    case 'compound': {
      const outcomes: string[] = [];
      for (const doc of step.docs) {
        try {
          await store.insertCompound({ ...doc });
          outcomes.push('ok');
        } catch (error) {
          outcomes.push(errorCode(error));
        }
      }
      return outcomes;
    }
    case 'stored':
      return (await store.rows()).length;
    case 'create': {
      let outcome = 'ok';
      try {
        await model.create(
          step.docs.map((doc) => ({ ...doc })),
          { ordered: true },
        );
      } catch (error) {
        outcome = errorCode(error);
      }
      const rows = (await store.rows()).map(fieldNames);
      if (!step.thenCount) return { outcome, rows };
      return {
        outcome,
        rows,
        count: await model.countDocuments(step.thenCount),
      };
    }
    case 'timestamps':
      return (await store.rows()).map((doc) => typeof doc.updatedAt);
  }
}

/**
 * Runs every case against the store the harness gives (a fresh one per case)
 * and expects MongoDB's answer.
 */
export function describeFakeAdsStoreFidelity(
  name: string,
  harness: () => Promise<FidelityStore>,
): void {
  describe(`permit store fidelity table: ${name}`, () => {
    it.each(FIDELITY_CASES.map((c) => [`${c.id} ${c.what}`, c] as const))(
      '%s',
      async (_label, c) => {
        const store = await harness();
        const rows = c.rows ?? [];
        const inserts = await storeRows(store, rows);
        const answer = await runStep(store, c.step);
        expect({ inserts, answer }).toEqual({
          inserts: c.inserts ?? rows.map(() => 'ok'),
          answer: c.expected,
        });
      },
    );
  });
}
