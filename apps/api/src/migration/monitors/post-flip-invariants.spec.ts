import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose, { Types } from 'mongoose';

import { hmacId } from '../hmac-id';
import { assertReadOnlyPipeline, readOnlySource } from '../read-only-source';
import {
  ACTIVE_WITHDRAW_SLOTS,
  type BalanceSource,
  ORPHAN_COLLECTIONS,
  POST_FLIP_CHECK_CADENCE,
  type PostFlipBaseline,
  type PostFlipFinding,
  type PostFlipObservation,
  POST_FLIP_FINDING_ID_CAP,
  PostFlipMonitorError,
  evaluatePostFlipInvariants,
  productionBalanceSource,
  readHourlyInvariants,
  readMoneyInvariants,
} from './post-flip-invariants';

const KEY = Buffer.alloc(32, 9);
const NOW = new Date('2026-10-03T12:00:00.000Z');
const MINUTE = 60_000;
const WINDOW = {
  since: new Date(NOW.getTime() - 15 * MINUTE),
  until: NOW,
};

type Doc = Record<string, unknown>;
type Fixtures = Record<string, Doc[]>;

const WRITE_METHODS = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
  'bulkWrite',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'drop',
  'createIndex',
  'createIndexes',
  'rename',
] as const;

// ---------------------------------------------------------------------------
// A small in-memory stand-in for the driver, covering only the operators the
// monitors use. Anything else throws, so a reader cannot quietly depend on an
// operator this fake does not model; the real-Mongo spec covers the server.
// ---------------------------------------------------------------------------

function isOid(value: unknown): value is Types.ObjectId {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function same(a: unknown, b: unknown): boolean {
  if (isOid(a) || isOid(b)) {
    return isOid(a) && isOid(b) && a.toHexString() === b.toHexString();
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function orderKey(value: unknown): string | number {
  if (isOid(value)) return value.toHexString();
  if (value instanceof Date) return value.getTime();
  return value as string | number;
}

function compare(a: unknown, b: unknown): number {
  const left = orderKey(a);
  const right = orderKey(b);
  if (left === right) return 0;
  if (left === null || left === undefined) return -1;
  if (right === null || right === undefined) return 1;
  return left < right ? -1 : 1;
}

function isMissing(value: unknown): boolean {
  return value === null || value === undefined;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((branch) => matches(doc, branch));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    const value = doc[key];
    if (condition === null) return isMissing(value);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !isOid(condition) &&
      !(condition instanceof Date) &&
      Object.keys(condition).every((op) => op.startsWith('$'))
    ) {
      return Object.entries(condition as Doc).every(([op, arg]) => {
        switch (op) {
          case '$ne':
            return arg === null ? !isMissing(value) : !same(value, arg);
          case '$gt':
            return !isMissing(value) && compare(value, arg) > 0;
          case '$gte':
            return !isMissing(value) && compare(value, arg) >= 0;
          case '$lt':
            return !isMissing(value) && compare(value, arg) < 0;
          case '$in':
            return (arg as unknown[]).some((item) => same(value, item));
          case '$size':
            return Array.isArray(value) && value.length === arg;
          default:
            throw new Error(`fake: unsupported ${op}`);
        }
      });
    }
    return same(value, condition);
  });
}

function fieldRef(expression: unknown): string {
  if (typeof expression !== 'string' || !expression.startsWith('$')) {
    throw new Error('fake: expected a $field reference');
  }
  return expression.slice(1);
}

function toObjectIdOrNull(value: unknown): Types.ObjectId | null {
  if (isOid(value)) return value;
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  return null;
}

function runPipeline(
  fixtures: Fixtures,
  input: Doc[],
  pipeline: readonly Doc[],
): Doc[] {
  let docs = input.map((doc) => ({ ...doc }));
  for (const stage of pipeline) {
    const [name, spec] = Object.entries(stage)[0] as [string, Doc];
    switch (name) {
      case '$match':
        docs = docs.filter((doc) => matches(doc, spec));
        break;
      case '$project':
        docs = docs.map((doc) =>
          Object.fromEntries(
            Object.entries(doc).filter(
              ([key]) => key === '_id' || spec[key] === 1,
            ),
          ),
        );
        break;
      case '$addFields':
        docs = docs.map((doc) => {
          const next = { ...doc };
          for (const [field, expression] of Object.entries(spec)) {
            const convert = (expression as { $convert?: Doc }).$convert;
            if (!convert || convert.to !== 'objectId') {
              throw new Error('fake: only $convert to objectId');
            }
            next[field] = toObjectIdOrNull(doc[fieldRef(convert.input)]);
          }
          return next;
        });
        break;
      case '$lookup': {
        const from = fixtures[spec.from as string] ?? [];
        const local = spec.localField as string;
        const foreign = spec.foreignField as string;
        docs = docs.map((doc) => ({
          ...doc,
          [spec.as as string]: from
            .filter((other) =>
              isMissing(doc[local])
                ? isMissing(other[foreign])
                : same(other[foreign], doc[local]),
            )
            .map((other) => ({ _id: other._id })),
        }));
        break;
      }
      case '$group': {
        const key = fieldRef(spec._id);
        const groups = new Map<string, Doc>();
        for (const doc of docs) {
          const value = doc[key] ?? null;
          const id = isOid(value) ? `o:${value.toHexString()}` : String(value);
          const group = groups.get(id) ?? { _id: value };
          for (const [field, accumulator] of Object.entries(spec)) {
            if (field === '_id') continue;
            if ((accumulator as Doc).$sum !== 1) {
              throw new Error('fake: only { $sum: 1 }');
            }
            group[field] = ((group[field] as number) ?? 0) + 1;
          }
          groups.set(id, group);
        }
        docs = [...groups.values()];
        break;
      }
      case '$facet':
        docs = [
          Object.fromEntries(
            Object.entries(spec).map(([field, sub]) => [
              field,
              runPipeline(fixtures, docs, sub as Doc[]),
            ]),
          ),
        ];
        break;
      case '$count':
        // Like the server: no document at all when nothing reached $count.
        docs = docs.length
          ? [{ [spec as unknown as string]: docs.length }]
          : [];
        break;
      case '$sort': {
        const [[field, direction]] = Object.entries(spec) as [string, number][];
        docs = [...docs].sort(
          (a, b) => direction * compare(a[field], b[field]),
        );
        break;
      }
      case '$limit':
        docs = docs.slice(0, spec as unknown as number);
        break;
      default:
        throw new Error(`fake: unsupported stage ${name}`);
    }
  }
  return docs;
}

type Call = { collection: string; method: string; options?: Doc };

function fakeDb(fixtures: Fixtures) {
  const calls: Call[] = [];
  const pipelines: Doc[][] = [];
  const writes: jest.Mock[] = [];
  const db = {
    collection(name: string) {
      const rows = () => fixtures[name] ?? [];
      const handle: Record<string, unknown> = {
        find(filter: Doc, options: Doc) {
          calls.push({ collection: name, method: 'find', options });
          return {
            toArray: async () => {
              let docs = rows().filter((doc) => matches(doc, filter));
              if (options.sort) {
                docs = runPipeline(fixtures, docs, [{ $sort: options.sort }]);
              }
              if (options.limit) docs = docs.slice(0, options.limit as number);
              if (options.projection) {
                docs = runPipeline(fixtures, docs, [
                  { $project: options.projection },
                ]);
              }
              return docs;
            },
          };
        },
        async countDocuments(filter: Doc, options: Doc) {
          calls.push({ collection: name, method: 'countDocuments', options });
          return rows().filter((doc) => matches(doc, filter)).length;
        },
        aggregate(pipeline: Doc[], options: Doc) {
          calls.push({ collection: name, method: 'aggregate', options });
          pipelines.push(pipeline);
          return {
            toArray: async () => runPipeline(fixtures, rows(), pipeline),
          };
        },
      };
      for (const method of WRITE_METHODS) {
        const spy = jest.fn();
        writes.push(spy);
        handle[method] = spy;
      }
      return handle;
    },
  } as unknown as mongoose.mongo.Db;
  return { db, calls, pipelines, writes };
}

// ---------------------------------------------------------------------------
// Synthetic fixtures
// ---------------------------------------------------------------------------

const oid = (n: number) =>
  new Types.ObjectId(
    `64f0000000000000000000${n.toString(16).padStart(2, '0')}`,
  );

const alice = oid(1);
const bob = oid(2);
const carol = oid(3);
const ghost = oid(99);

function cleanFixtures(): Fixtures {
  return {
    users: [
      { _id: alice, email: 'alice@example.test', balance: 1234.56 },
      { _id: bob, email: 'bob@example.test' },
      { _id: carol, email: 'carol@example.test' },
    ],
    withdraws: [
      {
        _id: oid(10),
        user_id: alice,
        authorization_slot_active: true,
        amount: 777.77,
      },
      { _id: oid(11), user_id: bob, solana_slot_active: true },
      {
        _id: oid(12),
        user_id: carol,
        withdraw_mode: 'manual',
        status: 'pending',
      },
      { _id: oid(13), user_id: carol, withdraw_mode: 'manual', status: 'paid' },
      {
        _id: oid(14),
        user_id: bob,
        chain_record_state: 'broadcast',
        chain_record_broadcast_at: new Date(NOW.getTime() - 5 * MINUTE),
      },
      {
        _id: oid(15),
        user_id: alice,
        chain_record_state: 'recorded',
        chain_record_broadcast_at: new Date(NOW.getTime() - 180 * MINUTE),
      },
    ],
    conversions: [
      {
        _id: oid(20),
        user_id: alice,
        updatedAt: new Date(NOW.getTime() - MINUTE),
      },
      {
        _id: oid(21),
        user_id: bob.toHexString(),
        updatedAt: new Date(NOW.getTime() - 2 * MINUTE),
      },
      {
        _id: oid(22),
        aff_sub1: 'user_id:guest',
        updatedAt: new Date(NOW.getTime() - 60 * MINUTE),
      },
    ],
    points: [{ _id: oid(30), user_id: alice, point: 50 }],
    withdrawmethods: [{ _id: oid(40), user_id: bob, account_no: '0012345678' }],
  };
}

const ZERO_BASELINE: PostFlipBaseline = {
  orphans: { conversions: 0, withdraws: 0, points: 0, withdrawmethods: 0 },
};

/** Stands in for the canonical computation: it alone sees amounts. */
function fakeBalances(balances: Map<Types.ObjectId, number>): BalanceSource {
  return {
    async findNegativeBalances({ limit }) {
      const negative = [...balances.entries()]
        .filter(([, amount]) => amount < 0)
        .map(([id]) => id);
      return { count: negative.length, userIds: negative.slice(0, limit) };
    },
  };
}

const NO_NEGATIVES = fakeBalances(new Map([[alice, 10]]));

async function observe(
  fixtures: Fixtures,
  options: { balances?: BalanceSource; received?: number } = {},
) {
  const fake = fakeDb(fixtures);
  const source = readOnlySource(fake.db, { maxTimeMS: 30_000 });
  const money = await readMoneyInvariants({
    source,
    hmacKey: KEY,
    balances: options.balances ?? NO_NEGATIVES,
    now: NOW,
    broadcastStaleAfterMs: 30 * MINUTE,
    postbacks: { received: options.received ?? 2, ...WINDOW },
  });
  const hourly = await readHourlyInvariants({ source, hmacKey: KEY });
  const observation: PostFlipObservation = { ...money, ...hourly };
  return { fake, observation };
}

function finding(findings: PostFlipFinding[], check: string): PostFlipFinding {
  const found = findings.find((entry) => entry.check === check);
  if (!found) throw new Error(`no finding for ${check}`);
  return found;
}

function violations(findings: PostFlipFinding[]): string[] {
  return findings
    .filter((entry) => entry.status === 'violation')
    .map((entry) => entry.check);
}

describe('post-flip invariant monitors (#3011)', () => {
  it('reports every check as ok on a clean fixture', async () => {
    const { observation } = await observe(cleanFixtures());
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);

    expect(findings.map((entry) => entry.check)).toEqual([
      'negative_balance',
      'withdraw_active_slot:authorization',
      'withdraw_active_slot:solana',
      'withdraw_active_slot:manual_pending',
      'stale_broadcast',
      'postback_upsert_gap',
      'orphans:conversions',
      'orphans:withdraws',
      'orphans:points',
      'orphans:withdrawmethods',
    ]);
    expect(violations(findings)).toEqual([]);
    for (const entry of findings) {
      expect(entry).toEqual({
        check: entry.check,
        cadence: entry.check.startsWith('orphans:') ? '1h' : '15m',
        status: 'ok',
        count: 0,
        ids: [],
      });
    }
  });

  it('flags a negative balance with the member as an HMAC id', async () => {
    const balances = fakeBalances(
      new Map([
        [alice, 10],
        [bob, -1234.56],
      ]),
    );
    const { observation } = await observe(cleanFixtures(), { balances });
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);

    expect(finding(findings, 'negative_balance')).toEqual({
      check: 'negative_balance',
      cadence: '15m',
      status: 'violation',
      count: 1,
      ids: [hmacId(KEY, bob)],
    });
    expect(violations(findings)).toEqual(['negative_balance']);
  });

  it('flags two active withdraws on one authorization lock, and only that lock', async () => {
    const fixtures = cleanFixtures();
    fixtures.withdraws.push({
      _id: oid(16),
      user_id: alice,
      authorization_slot_active: true,
    });
    const { observation } = await observe(fixtures);
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);

    expect(finding(findings, 'withdraw_active_slot:authorization')).toEqual({
      check: 'withdraw_active_slot:authorization',
      cadence: '15m',
      status: 'violation',
      count: 1,
      ids: [hmacId(KEY, alice)],
    });
    expect(violations(findings)).toEqual([
      'withdraw_active_slot:authorization',
    ]);
  });

  it('flags two active Solana slots and two pending manual requests for one member', async () => {
    const fixtures = cleanFixtures();
    fixtures.withdraws.push(
      { _id: oid(17), user_id: bob, solana_slot_active: true },
      {
        _id: oid(18),
        user_id: carol,
        withdraw_mode: 'manual',
        status: 'pending',
      },
    );
    const { observation } = await observe(fixtures);
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);

    expect(violations(findings)).toEqual([
      'withdraw_active_slot:solana',
      'withdraw_active_slot:manual_pending',
    ]);
    expect(finding(findings, 'withdraw_active_slot:solana').ids).toEqual([
      hmacId(KEY, bob),
    ]);
    expect(
      finding(findings, 'withdraw_active_slot:manual_pending').ids,
    ).toEqual([hmacId(KEY, carol)]);
  });

  it('flags a stale broadcast, not a fresh one, and treats a broadcast without a time as stale', async () => {
    const fixtures = cleanFixtures();
    fixtures.withdraws.push(
      {
        _id: oid(50),
        user_id: alice,
        chain_record_state: 'broadcast',
        chain_record_broadcast_at: new Date(NOW.getTime() - 120 * MINUTE),
      },
      { _id: oid(51), user_id: carol, chain_record_state: 'broadcast' },
    );
    const { observation } = await observe(fixtures);
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);

    expect(finding(findings, 'stale_broadcast')).toEqual({
      check: 'stale_broadcast',
      cadence: '15m',
      status: 'violation',
      count: 2,
      ids: [hmacId(KEY, oid(50)), hmacId(KEY, oid(51))],
    });
    expect(violations(findings)).toEqual(['stale_broadcast']);
  });

  it('leaves a fresh broadcast alone', async () => {
    const { observation } = await observe(cleanFixtures());
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);
    expect(finding(findings, 'stale_broadcast').status).toBe('ok');
  });

  it('flags postbacks received that differ from conversions upserted in the window', async () => {
    // Two conversions were updated inside the window; the third is older.
    const more = await observe(cleanFixtures(), { received: 5 });
    const fewer = await observe(cleanFixtures(), { received: 1 });
    const equal = await observe(cleanFixtures(), { received: 2 });

    const gap = (observation: PostFlipObservation) =>
      finding(
        evaluatePostFlipInvariants(observation, ZERO_BASELINE),
        'postback_upsert_gap',
      );
    expect(gap(more.observation)).toEqual({
      check: 'postback_upsert_gap',
      cadence: '15m',
      status: 'violation',
      count: 3,
      ids: [],
    });
    // More conversions written than postbacks received is what the other
    // conversion writers (withdrawals, quest and referral hooks, crons)
    // produce after the flip, so it is not a lost postback.
    expect(gap(fewer.observation)).toMatchObject({ status: 'ok', count: 0 });
    expect(gap(equal.observation)).toMatchObject({ status: 'ok', count: 0 });
  });

  it('does not report a gap when another writer updates conversions in the window', async () => {
    const fixtures = cleanFixtures();
    // A withdrawal settling and a quest hook touch two older conversions.
    for (const n of [23, 24]) {
      fixtures.conversions.push({
        _id: oid(n),
        user_id: alice,
        updatedAt: new Date(NOW.getTime() - 3 * MINUTE),
      });
    }
    const { observation } = await observe(fixtures, { received: 2 });
    expect(
      finding(
        evaluatePostFlipInvariants(observation, ZERO_BASELINE),
        'postback_upsert_gap',
      ),
    ).toEqual({
      check: 'postback_upsert_gap',
      cadence: '15m',
      status: 'ok',
      count: 0,
      ids: [],
    });
  });

  describe('when the balance source fails', () => {
    async function observeWith(balances: BalanceSource) {
      const fixtures = cleanFixtures();
      fixtures.withdraws.push({
        _id: oid(16),
        user_id: alice,
        authorization_slot_active: true,
      });
      const { observation } = await observe(fixtures, { balances });
      return evaluatePostFlipInvariants(observation, ZERO_BASELINE);
    }

    it('still reports the other money checks, and the balance check as an error', async () => {
      const findings = await observeWith(productionBalanceSource);

      expect(finding(findings, 'negative_balance')).toEqual({
        check: 'negative_balance',
        cadence: '15m',
        status: 'error',
        count: 0,
        ids: [],
        error: 'BALANCE_SOURCE_NOT_IMPLEMENTED',
      });
      expect(violations(findings)).toEqual([
        'withdraw_active_slot:authorization',
      ]);
      expect(findings.map((entry) => entry.check)).toEqual([
        'negative_balance',
        'withdraw_active_slot:authorization',
        'withdraw_active_slot:solana',
        'withdraw_active_slot:manual_pending',
        'stale_broadcast',
        'postback_upsert_gap',
        'orphans:conversions',
        'orphans:withdraws',
        'orphans:points',
        'orphans:withdrawmethods',
      ]);
    });

    it('reports any other adapter failure as a fixed code, never its message', async () => {
      const findings = await observeWith({
        findNegativeBalances: async () => {
          throw new Error(
            `fx lookup failed for ${bob.toHexString()} at 1234.56`,
          );
        },
      });

      expect(finding(findings, 'negative_balance')).toMatchObject({
        status: 'error',
        error: 'BALANCE_SOURCE_FAILED',
      });
      const report = JSON.stringify(findings);
      expect(report).not.toContain(bob.toHexString());
      expect(report).not.toContain('1234');
      expect(report).not.toContain('fx lookup');
    });
  });

  describe('orphans against the baseline', () => {
    function orphanFixtures(): Fixtures {
      const fixtures = cleanFixtures();
      fixtures.conversions.push(
        { _id: oid(60), user_id: ghost },
        { _id: oid(61), user_id: 'not-an-object-id' },
        { _id: oid(62) },
        { _id: oid(63), user_id: null },
      );
      fixtures.withdraws.push({ _id: oid(64), user_id: ghost });
      fixtures.withdrawmethods.push({ _id: oid(65), user_id: ghost });
      return fixtures;
    }

    it('reports orphans at the baseline as ok', async () => {
      const { observation } = await observe(orphanFixtures());
      const findings = evaluatePostFlipInvariants(observation, {
        orphans: {
          conversions: 2,
          withdraws: 1,
          points: 0,
          withdrawmethods: 1,
        },
      });

      expect(violations(findings)).toEqual([]);
      expect(finding(findings, 'orphans:conversions')).toEqual({
        check: 'orphans:conversions',
        cadence: '1h',
        status: 'ok',
        count: 2,
        ids: [hmacId(KEY, oid(60)), hmacId(KEY, oid(61))],
      });
    });

    it('flags baseline + 1', async () => {
      const { observation } = await observe(orphanFixtures());
      const findings = evaluatePostFlipInvariants(observation, {
        orphans: {
          conversions: 2,
          withdraws: 0,
          points: 0,
          withdrawmethods: 1,
        },
      });

      expect(violations(findings)).toEqual(['orphans:withdraws']);
      expect(finding(findings, 'orphans:withdraws')).toEqual({
        check: 'orphans:withdraws',
        cadence: '1h',
        status: 'violation',
        count: 1,
        ids: [hmacId(KEY, oid(64))],
      });
    });

    it('counts with one read-only $lookup aggregate per collection', async () => {
      const { fake } = await observe(orphanFixtures());
      const lookups = fake.pipelines.filter((pipeline) =>
        pipeline.some((stage) => '$lookup' in stage),
      );
      expect(lookups).toHaveLength(4);
      for (const pipeline of lookups) {
        expect(() => assertReadOnlyPipeline(pipeline)).not.toThrow();
        const lookup = pipeline.find((stage) => '$lookup' in stage)
          ?.$lookup as Doc;
        expect(lookup.from).toBe('users');
      }
    });
  });

  it('caps the ids but keeps the full count', async () => {
    const fixtures = cleanFixtures();
    const many = POST_FLIP_FINDING_ID_CAP + 5;
    for (let i = 0; i < many; i += 1) {
      fixtures.points.push({ _id: oid(100 + i), user_id: ghost });
    }
    const { observation } = await observe(fixtures);
    const entry = finding(
      evaluatePostFlipInvariants(observation, ZERO_BASELINE),
      'orphans:points',
    );
    expect(entry.count).toBe(many);
    expect(entry.ids).toHaveLength(POST_FLIP_FINDING_ID_CAP);
  });

  it('serializes to check names, counts and HMAC ids only', async () => {
    const fixtures = cleanFixtures();
    fixtures.withdraws.push(
      { _id: oid(16), user_id: alice, authorization_slot_active: true },
      { _id: oid(51), user_id: carol, chain_record_state: 'broadcast' },
    );
    fixtures.points.push({ _id: oid(70), user_id: ghost, point: 4321 });
    const balances = fakeBalances(new Map([[bob, -1234.56]]));
    const { observation } = await observe(fixtures, { balances, received: 9 });
    const findings = evaluatePostFlipInvariants(observation, ZERO_BASELINE);
    const report = JSON.stringify(findings);

    expect(violations(findings).length).toBeGreaterThan(0);
    expect(report).not.toMatch(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i);
    expect(report).not.toMatch(/[^\s"@]+@[^\s"@]+\.[^\s"@]+/);
    // Ids are checked as HMACs below; everything else must hold no amount.
    const withoutIds = JSON.stringify(
      findings.map(({ ids: _ids, ...rest }) => rest),
    );
    for (const amount of ['1234', '777', '4321', '0012345678']) {
      expect(withoutIds).not.toContain(amount);
    }
    for (const entry of findings) {
      expect(Object.keys(entry).sort()).toEqual([
        'cadence',
        'check',
        'count',
        'ids',
        'status',
      ]);
      for (const id of entry.ids) expect(id).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('reads through the facade only, on a secondary, and never calls a write method', async () => {
    const fixtures = cleanFixtures();
    fixtures.conversions.push({ _id: oid(60), user_id: ghost });
    const { fake } = await observe(fixtures);

    expect(fake.calls.length).toBeGreaterThan(0);
    expect([...new Set(fake.calls.map((call) => call.method))].sort()).toEqual([
      'aggregate',
      'countDocuments',
      'find',
    ]);
    for (const call of fake.calls) {
      expect(call.options).toMatchObject({
        readPreference: 'secondaryPreferred',
        maxTimeMS: 30_000,
      });
    }
    for (const spy of fake.writes) expect(spy).not.toHaveBeenCalled();
  });

  describe('contracts', () => {
    it('mirrors the active-slot predicates of the unique partial indexes in withdraw.schema.ts', () => {
      const schema = readFileSync(
        resolve(__dirname, '../../withdraw/schemas/withdraw.schema.ts'),
        'utf8',
      ).replace(/\s+/g, ' ');
      expect(schema).toContain(
        "{ user_id: 1 }, { name: 'uniq_active_withdraw_authorization_per_user', unique: true, partialFilterExpression: { authorization_slot_active: true }, },",
      );
      expect(schema).toContain(
        "{ user_id: 1, solana_slot_active: 1 }, { name: 'uniq_withdraw_solana_active_slot_per_user', unique: true, collation: { locale: 'simple' }, partialFilterExpression: { solana_slot_active: true }, },",
      );
      expect(schema).toContain(
        "{ user_id: 1, withdraw_mode: 1, status: 1 }, { unique: true, partialFilterExpression: { withdraw_mode: 'manual', status: 'pending', }, },",
      );
      expect(ACTIVE_WITHDRAW_SLOTS).toEqual({
        authorization: { authorization_slot_active: true },
        solana: { solana_slot_active: true },
        manual_pending: { withdraw_mode: 'manual', status: 'pending' },
      });
    });

    it('checks orphans in the four member-owned collections, hourly, and money every 15 minutes', () => {
      expect(ORPHAN_COLLECTIONS).toEqual([
        'conversions',
        'withdraws',
        'points',
        'withdrawmethods',
      ]);
      expect(POST_FLIP_CHECK_CADENCE).toEqual({
        negative_balance: '15m',
        withdraw_active_slot: '15m',
        stale_broadcast: '15m',
        postback_upsert_gap: '15m',
        orphans: '1h',
      });
    });
  });

  describe('evaluation guards', () => {
    const okSample = { count: 0, ids: [] };

    it('refuses an observation that carries a raw id instead of an HMAC', () => {
      expect(() =>
        evaluatePostFlipInvariants(
          { negativeBalances: { count: 1, ids: [alice.toHexString()] } },
          ZERO_BASELINE,
        ),
      ).toThrow(PostFlipMonitorError);
    });

    it('refuses a count below the number of ids, or a negative count', () => {
      for (const sample of [
        { count: 0, ids: [hmacId(KEY, alice)] },
        { count: -1, ids: [] },
      ]) {
        expect(() =>
          evaluatePostFlipInvariants(
            { staleBroadcasts: sample },
            ZERO_BASELINE,
          ),
        ).toThrow(PostFlipMonitorError);
      }
    });

    it('refuses orphans without a usable baseline', () => {
      const orphans = {
        conversions: okSample,
        withdraws: okSample,
        points: okSample,
        withdrawmethods: okSample,
      };
      for (const baseline of [
        { orphans: { conversions: 0, withdraws: 0, points: 0 } },
        { orphans: { ...ZERO_BASELINE.orphans, points: -1 } },
        {},
      ]) {
        expect(() =>
          evaluatePostFlipInvariants({ orphans }, baseline as PostFlipBaseline),
        ).toThrow(PostFlipMonitorError);
      }
    });

    it('refuses a read error outside the closed vocabulary', () => {
      expect(() =>
        evaluatePostFlipInvariants(
          { negativeBalances: { error: 'boom' as never } },
          ZERO_BASELINE,
        ),
      ).toThrow(PostFlipMonitorError);
    });

    it('evaluates only the checks that were observed', () => {
      const findings = evaluatePostFlipInvariants(
        { postbacks: { received: 1, upserted: 1 } },
        ZERO_BASELINE,
      );
      expect(findings).toEqual([
        {
          check: 'postback_upsert_gap',
          cadence: '15m',
          status: 'ok',
          count: 0,
          ids: [],
        },
      ]);
    });
  });

  describe('monitor inputs', () => {
    it('refuses a non-positive staleness threshold or an empty window', async () => {
      const source = readOnlySource(fakeDb(cleanFixtures()).db, {
        maxTimeMS: 1_000,
      });
      const base = {
        source,
        hmacKey: KEY,
        balances: NO_NEGATIVES,
        now: NOW,
        broadcastStaleAfterMs: 30 * MINUTE,
        postbacks: { received: 0, ...WINDOW },
      };
      await expect(
        readMoneyInvariants({ ...base, broadcastStaleAfterMs: 0 }),
      ).rejects.toThrow(PostFlipMonitorError);
      await expect(
        readMoneyInvariants({
          ...base,
          postbacks: { received: 0, since: NOW, until: WINDOW.since },
        }),
      ).rejects.toThrow(PostFlipMonitorError);
      await expect(
        readMoneyInvariants({
          ...base,
          postbacks: { received: -1, ...WINDOW },
        }),
      ).rejects.toThrow(PostFlipMonitorError);
    });

    it('ships the production balance adapter as an explicit stub', async () => {
      await expect(
        productionBalanceSource.findNegativeBalances({ limit: 1 }),
      ).rejects.toMatchObject({ code: 'BALANCE_SOURCE_NOT_IMPLEMENTED' });
    });
  });
});
