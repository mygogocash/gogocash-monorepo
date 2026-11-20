import { Types } from 'mongoose';

/**
 * #4209 (BE-10) test support: just enough of the four collections the
 * GoGoPass admin reads touch (`memberships`, `users`,
 * `gogopass_benefit_redemptions`, `points`), held in memory. Filters and
 * pipelines are evaluated, not ignored, so a wrong filter shows up as a wrong
 * count. The matcher is strict: an operator or stage the reads are not
 * expected to build throws, so a test fails the moment the service builds
 * one. Every filter and pipeline handed in is recorded for assertions.
 *
 * Used only by the specs next to this folder; nothing in the API imports it.
 */

export type Doc = Record<string, unknown>;

/** Equality the way Mongo compares the values these filters hold. */
function same(a: unknown, b: unknown): boolean {
  // Strict, as Mongo is: an ObjectId equals only an ObjectId, never its hex
  // string, so a string id handed to a query that needs an ObjectId matches
  // nothing here, as it would in production (#5140 L5).
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (b === null) return a === null || a === undefined;
  return a === b;
}

function orderOf(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return String(value);
}

function compare(value: unknown, arg: unknown): number | null {
  if (value instanceof Date && arg instanceof Date) {
    return value.getTime() - arg.getTime();
  }
  if (typeof value === 'number' && typeof arg === 'number') {
    return value - arg;
  }
  return null;
}

function valueAt(doc: unknown, path: string): unknown {
  let current: unknown = doc;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Doc)[part];
  }
  return current;
}

function isOperatorObject(cond: unknown): cond is Doc {
  return (
    cond !== null &&
    typeof cond === 'object' &&
    !(cond instanceof Types.ObjectId) &&
    !(cond instanceof Date) &&
    !(cond instanceof RegExp) &&
    !Array.isArray(cond)
  );
}

function matchesValue(value: unknown, cond: unknown): boolean {
  if (!isOperatorObject(cond)) return same(value, cond);
  for (const [op, arg] of Object.entries(cond)) {
    switch (op) {
      case '$in':
        if (!(arg as unknown[]).some((item) => same(value, item))) {
          return false;
        }
        break;
      case '$ne':
        if (same(value, arg)) return false;
        break;
      case '$gt': {
        const diff = compare(value, arg);
        if (diff === null || diff <= 0) return false;
        break;
      }
      case '$gte': {
        const diff = compare(value, arg);
        if (diff === null || diff < 0) return false;
        break;
      }
      case '$lt': {
        const diff = compare(value, arg);
        if (diff === null || diff >= 0) return false;
        break;
      }
      case '$regex':
        if (
          typeof value !== 'string' ||
          !new RegExp(arg as string, (cond.$options as string) ?? '').test(
            value,
          )
        ) {
          return false;
        }
        break;
      case '$options':
        break;
      default:
        throw new Error(`operator not allowed in the GoGoPass reads: ${op}`);
    }
  }
  return true;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return (cond as Doc[]).some((f) => matches(doc, f));
    if (key === '$and') return (cond as Doc[]).every((f) => matches(doc, f));
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return matchesValue(valueAt(doc, key), cond);
  });
}

function sortDocs(docs: Doc[], sort: Record<string, 1 | -1>): Doc[] {
  const keys = Object.entries(sort);
  return [...docs].sort((a, b) => {
    for (const [key, dir] of keys) {
      const av = orderOf(valueAt(a, key));
      const bv = orderOf(valueAt(b, key));
      if (av < bv) return -dir;
      if (av > bv) return dir;
    }
    return 0;
  });
}

function setPath(target: Doc, path: string, value: unknown): void {
  const parts = path.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (current[part] === null || typeof current[part] !== 'object') {
      current[part] = {};
    }
    current = current[part] as Doc;
  }
  current[parts[parts.length - 1]] = value;
}

/** Inclusion projection, dotted paths included, as `$project` and `select`. */
function project(doc: Doc, fields: Doc): Doc {
  const out: Doc = {};
  const keepId = fields._id !== 0;
  for (const [path, flag] of Object.entries(fields)) {
    if (path === '_id' || !flag) continue;
    const value = valueAt(doc, path);
    if (value !== undefined) setPath(out, path, value);
    else keepEmbeddedParents(doc, out, path);
  }
  if (keepId && doc._id !== undefined) out._id = doc._id;
  return out;
}

/**
 * MongoDB keeps an embedded document whose included field is missing, as an
 * empty one: `'user.username': 1` on an account with no username answers
 * `user: {}`, not a row without `user` (#6402 Part 9b, checked on a real
 * replica set by the port contract).
 */
function keepEmbeddedParents(doc: Doc, out: Doc, path: string): void {
  const parts = path.split('.');
  for (let depth = 1; depth < parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join('.');
    if (!isOperatorObject(valueAt(doc, parent))) return;
    if (valueAt(out, parent) === undefined) setPath(out, parent, {});
  }
}

function selectFields(value: string | Doc): Doc {
  if (typeof value !== 'string') return value;
  const fields: Doc = {};
  for (const field of value.split(/\s+/).filter(Boolean)) {
    if (field.startsWith('-')) fields[field.slice(1)] = 0;
    else fields[field] = 1;
  }
  return fields;
}

/** One collection: find / findOne / findById chains and aggregate. */
export class FakeCollection {
  readonly filters: Doc[] = [];
  readonly pipelines: Doc[][] = [];
  readonly calls: string[] = [];
  readonly maxTimes: number[] = [];
  /** Set to make every read on this collection fail the way a driver does. */
  failWith: Error | null = null;

  constructor(
    readonly name: string,
    public docs: Doc[],
    private readonly others: () => Record<string, Doc[]> = () => ({}),
  ) {}

  private chain(rows: () => Doc[], single: boolean) {
    let fields: Doc | undefined;
    const run = () => {
      if (this.failWith) throw this.failWith;
      let out = rows();
      if (fields) out = out.map((doc) => project(doc, fields as Doc));
      else out = out.map((doc) => ({ ...doc }));
      return single ? (out[0] ?? null) : out;
    };
    const query = {
      select: (value: string | Doc) => {
        fields = selectFields(value);
        return query;
      },
      lean: () => query,
      maxTimeMS: (ms: number) => {
        this.maxTimes.push(ms);
        return query;
      },
      exec: () => {
        try {
          return Promise.resolve(run());
        } catch (error) {
          return Promise.reject(error);
        }
      },
    };
    return query;
  }

  find(filter: Doc = {}) {
    this.calls.push('find');
    this.filters.push(filter);
    return this.chain(
      () => this.docs.filter((doc) => matches(doc, filter)),
      false,
    );
  }

  findOne(filter: Doc = {}) {
    this.calls.push('findOne');
    this.filters.push(filter);
    return this.chain(
      () => this.docs.filter((doc) => matches(doc, filter)),
      true,
    );
  }

  findById(id: unknown) {
    this.calls.push('findById');
    this.filters.push({ _id: id });
    return this.chain(() => this.docs.filter((doc) => same(doc._id, id)), true);
  }

  aggregate(pipeline: Doc[], options?: { maxTimeMS?: number }) {
    this.calls.push('aggregate');
    this.pipelines.push(pipeline);
    if (options?.maxTimeMS !== undefined) this.maxTimes.push(options.maxTimeMS);
    return {
      exec: () => {
        if (this.failWith) return Promise.reject(this.failWith);
        try {
          return Promise.resolve(this.run(this.docs, pipeline));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    };
  }

  private run(input: Doc[], pipeline: Doc[]): Doc[] {
    let docs = input.map((doc) => ({ ...doc }));
    for (const stage of pipeline) {
      const [name, arg] = Object.entries(stage)[0] ?? [];
      if (Object.keys(stage).length !== 1) {
        throw new Error('one operator per stage');
      }
      switch (name) {
        case '$match':
          docs = docs.filter((doc) => matches(doc, arg as Doc));
          break;
        case '$lookup': {
          const lookup = arg as {
            from: string;
            localField: string;
            foreignField: string;
            pipeline?: Doc[];
            as: string;
          };
          const foreign = this.others()[lookup.from];
          if (!foreign) throw new Error(`unknown collection ${lookup.from}`);
          docs = docs.map((doc) => {
            const local = valueAt(doc, lookup.localField);
            const joined = foreign.filter((row) =>
              same(valueAt(row, lookup.foreignField), local),
            );
            return {
              ...doc,
              [lookup.as]: this.run(joined, lookup.pipeline ?? []),
            };
          });
          break;
        }
        case '$unwind': {
          if (typeof arg !== 'string') throw new Error('$unwind path only');
          const field = arg.slice(1);
          docs = docs.flatMap((doc) => {
            const value = doc[field];
            if (!Array.isArray(value)) return value === undefined ? [] : [doc];
            return value.map((item) => ({ ...doc, [field]: item }));
          });
          break;
        }
        case '$sort':
          docs = sortDocs(docs, arg as Record<string, 1 | -1>);
          break;
        case '$skip':
          docs = docs.slice(arg as number);
          break;
        case '$limit':
          docs = docs.slice(0, arg as number);
          break;
        case '$project':
          docs = docs.map((doc) => project(doc, arg as Doc));
          break;
        case '$count':
          docs = docs.length ? [{ [arg as string]: docs.length }] : [];
          break;
        case '$facet': {
          const facets: Doc = {};
          for (const [key, sub] of Object.entries(arg as Doc)) {
            facets[key] = this.run(docs, sub as Doc[]);
          }
          docs = [facets];
          break;
        }
        default:
          throw new Error(`stage not allowed in the GoGoPass reads: ${name}`);
      }
    }
    return docs;
  }
}

/* ---------- the fixture: the admin mock's five members, as stored ---------- */

/** The admin mock's frozen clock for the GoGoPass reads (parity test). */
export const FIXTURE_NOW = new Date('2026-11-01T04:00:00.000Z');

const id = (suffix: string) =>
  new Types.ObjectId(`665f0c0ffee0000000000${suffix}`);

export const IDS = {
  u1: id('a01'),
  u2: id('a02'),
  u4: id('a04'),
  u7: id('a07'),
  u8: id('a08'),
  /** Same user, but the membership is the legacy admin kind. */
  adminSource: id('b01'),
  otherEntitlement: id('b02'),
  sandbox: id('b03'),
  unknownStatus: id('b04'),
  anonymized: id('b05'),
  /** A user with no membership row at all. */
  noMembership: id('b06'),
  /** A Vietnam member, only added by the scope tests. */
  vietnam: id('c01'),
};

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function membership(userId: Types.ObjectId, fields: Doc): Doc {
  return {
    _id: new Types.ObjectId(),
    user_id: userId,
    tier_id: new Types.ObjectId('665f0c0ffee0000000000f01'),
    status: 'active',
    source: 'revenuecat',
    provider_app_user_id: `rc-${String(userId)}`,
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly',
    provider_environment: 'production',
    provider_management_url: 'https://apps.apple.com/account/subscriptions',
    ...fields,
  };
}

function user(userId: Types.ObjectId, fields: Doc): Doc {
  return {
    _id: userId,
    email: `${String(userId)}@example.com`,
    phone: '+66812345678',
    anonymized_at: null,
    ...fields,
  };
}

function waiver(
  userId: Types.ObjectId,
  periodStart: Date,
  slot: number,
  discount: number,
): Doc {
  return {
    _id: new Types.ObjectId(),
    user_id: userId,
    membership_id: new Types.ObjectId(),
    withdraw_id: new Types.ObjectId(),
    benefit_key: 'withdraw_fee_waiver_v1',
    period_start: periodStart,
    period_end: new Date(periodStart.getTime() + 30 * 86_400_000),
    slot,
    base_fee: 25,
    discount_amount: discount,
    final_fee: 25 - discount,
    policy_version: 'gogopass-v1',
  };
}

function bonus(
  userId: Types.ObjectId,
  type: 'add' | 'remove',
  point: number,
  action = 'quest_task_v2_gogopass_bonus',
): Doc {
  return { _id: new Types.ObjectId(), user_id: userId, type, point, action };
}

export type GoGoPassFixture = {
  memberships: Doc[];
  users: Doc[];
  redemptions: Doc[];
  points: Doc[];
};

/**
 * The admin mock's five memberships (u1, u2, u4, u7, u8 in
 * `apps/admin/src/lib/mockAdminV2MembersQuest.ts`), stored the way the API
 * stores them, plus rows every read must leave out. At FIXTURE_NOW the mock
 * answers 4 pilot members, 3 waivers, 47.90 THB and 38 points; so must the
 * API.
 */
export function goGoPassFixture(): GoGoPassFixture {
  const memberships = [
    membership(IDS.u1, {
      provider_status: 'active',
      provider_store: 'app_store',
      start_date: day('2026-01-15'),
      original_purchase_at: day('2026-01-15'),
      end_date: day('2027-01-15'),
      will_renew: true,
    }),
    // No original purchase stored: the month falls back to start_date.
    membership(IDS.u2, {
      provider_status: 'cancelled',
      status: 'cancelled',
      provider_store: 'play_store',
      start_date: day('2026-03-01'),
      end_date: day('2026-12-01'),
      will_renew: false,
    }),
    membership(IDS.u4, {
      provider_status: 'billing_issue',
      provider_store: 'app_store',
      start_date: day('2026-06-01'),
      original_purchase_at: day('2026-06-01'),
      end_date: day('2027-06-01'),
      will_renew: true,
    }),
    membership(IDS.u7, {
      provider_status: 'grace_period',
      provider_store: 'play_store',
      start_date: day('2026-08-01'),
      original_purchase_at: day('2026-08-01'),
      end_date: day('2027-08-01'),
      will_renew: true,
    }),
    membership(IDS.u8, {
      provider_status: 'expired',
      status: 'expired',
      provider_store: 'app_store',
      start_date: day('2025-12-01'),
      original_purchase_at: day('2025-12-01'),
      end_date: day('2026-06-01'),
      will_renew: false,
    }),
    // Left out of every read: not a RevenueCat GoGoPass row in this
    // environment with a contract status, or the account is erased.
    membership(IDS.adminSource, {
      source: 'admin',
      provider_status: 'active',
      start_date: day('2026-02-01'),
      end_date: day('2027-02-01'),
    }),
    membership(IDS.otherEntitlement, {
      provider_entitlement_id: 'gogopass_plus',
      provider_status: 'active',
      start_date: day('2026-02-01'),
      end_date: day('2027-02-01'),
    }),
    membership(IDS.sandbox, {
      provider_environment: 'sandbox',
      provider_status: 'active',
      start_date: day('2026-02-01'),
      end_date: day('2027-02-01'),
    }),
    membership(IDS.unknownStatus, {
      provider_status: 'paused',
      start_date: day('2026-02-01'),
      end_date: day('2027-02-01'),
    }),
    membership(IDS.anonymized, {
      provider_status: 'active',
      start_date: day('2026-02-01'),
      end_date: day('2027-02-01'),
    }),
  ];
  const users = [
    user(IDS.u1, { username: 'somchai.k', market: 'TH' }),
    user(IDS.u2, { username: 'Nok_Thai', market: 'TH' }),
    // A legacy home-market account: no market and no username stored.
    user(IDS.u4, {}),
    user(IDS.u7, { username: 'pim.ws', market: 'TH' }),
    user(IDS.u8, { username: 'ex.member', market: 'TH' }),
    user(IDS.adminSource, { username: 'admin.tier', market: 'TH' }),
    user(IDS.otherEntitlement, { username: 'plus.member', market: 'TH' }),
    user(IDS.sandbox, { username: 'sandbox.tester', market: 'TH' }),
    user(IDS.unknownStatus, { username: 'paused.member', market: 'TH' }),
    user(IDS.anonymized, {
      username: 'deleted.member',
      market: 'TH',
      anonymized_at: day('2026-10-01'),
    }),
    user(IDS.noMembership, { username: 'no.pass', market: 'TH' }),
  ];
  const redemptions = [
    // u1: month [15 Oct, 15 Nov). One waiver this month, one last month, and
    // one a millisecond off this month's start (never this month).
    waiver(IDS.u1, day('2026-10-15'), 1, 15.5),
    waiver(IDS.u1, day('2026-09-15'), 1, 9),
    waiver(IDS.u1, new Date('2026-10-15T00:00:00.001Z'), 2, 1),
    // u2: month [1 Nov, 1 Dec), both waivers.
    waiver(IDS.u2, day('2026-11-01'), 1, 20),
    waiver(IDS.u2, day('2026-11-01'), 2, 12.4),
    // u8 is expired: its waiver is never this month's.
    waiver(IDS.u8, day('2026-11-01'), 1, 20),
    // Left-out members' waivers.
    waiver(IDS.adminSource, day('2026-11-01'), 1, 20),
    waiver(IDS.otherEntitlement, day('2026-11-01'), 1, 20),
    waiver(IDS.sandbox, day('2026-11-01'), 1, 20),
    waiver(IDS.unknownStatus, day('2026-11-01'), 1, 20),
    waiver(IDS.anonymized, day('2026-11-01'), 1, 20),
  ];
  const points = [
    bonus(IDS.u1, 'add', 40),
    bonus(IDS.u1, 'remove', 10),
    // Not the GoGoPass bonus: never counted.
    bonus(IDS.u1, 'add', 500, 'quest_task_v2'),
    bonus(IDS.u2, 'add', 8),
    bonus(IDS.u4, 'add', 1),
    bonus(IDS.u4, 'remove', 3),
    bonus(IDS.u8, 'add', 5),
    bonus(IDS.u8, 'remove', 5),
    bonus(IDS.adminSource, 'add', 100),
    bonus(IDS.otherEntitlement, 'add', 100),
    bonus(IDS.sandbox, 'add', 100),
    bonus(IDS.unknownStatus, 'add', 100),
    bonus(IDS.anonymized, 'add', 100),
  ];
  return { memberships, users, redemptions, points };
}

/** The Vietnam member the scope tests add: one waiver this month, 7 points. */
export function addVietnamMember(fixture: GoGoPassFixture): void {
  fixture.memberships.push(
    membership(IDS.vietnam, {
      provider_status: 'active',
      provider_store: 'play_store',
      start_date: day('2026-09-01'),
      original_purchase_at: day('2026-09-01'),
      end_date: day('2027-09-01'),
      will_renew: true,
    }),
  );
  fixture.users.push(user(IDS.vietnam, { username: 'lan.vn', market: 'VN' }));
  // Its month is [1 Nov, 1 Dec).
  fixture.redemptions.push(waiver(IDS.vietnam, day('2026-11-01'), 1, 5));
  fixture.points.push(bonus(IDS.vietnam, 'add', 7));
}

export type GoGoPassModels = {
  memberships: FakeCollection;
  users: FakeCollection;
  redemptions: FakeCollection;
  points: FakeCollection;
};

/** One fake model per collection; `memberships` can join `users`. */
export function goGoPassModels(fixture: GoGoPassFixture): GoGoPassModels {
  const users = new FakeCollection('users', fixture.users);
  const memberships = new FakeCollection(
    'memberships',
    fixture.memberships,
    () => ({ users: users.docs }),
  );
  return {
    memberships,
    users,
    redemptions: new FakeCollection(
      'gogopass_benefit_redemptions',
      fixture.redemptions,
    ),
    points: new FakeCollection('points', fixture.points),
  };
}
