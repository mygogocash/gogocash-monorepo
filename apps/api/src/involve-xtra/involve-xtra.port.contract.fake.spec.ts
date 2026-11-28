import { Types } from 'mongoose';

import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import {
  describeInvolveXtraPortContract,
  type InvolveXtraContractHarness,
  type InvolveXtraStoreFault,
} from './involve-xtra.port.contract';

type Doc = Record<string, unknown>;
type Fail = 'count' | 'find' | 'findOne' | 'updateOne' | 'updateMany' | null;

class MemDocument {
  constructor(data: Doc) {
    Object.assign(this, data);
  }
}

function withObjectId(doc: Doc, keys: string[]): Doc {
  const out: Doc = { ...doc };
  for (const key of keys) {
    if (typeof out[key] === 'string') out[key] = new Types.ObjectId(out[key]);
  }
  return out;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
    return a.equals(b);
  }
  return a === b;
}

function compareRange(
  actual: unknown,
  operand: unknown,
  op: '$gte' | '$gt' | '$lte' | '$lt',
): boolean {
  if (operand instanceof Date) {
    if (!(actual instanceof Date)) return false;
    const diff = actual.getTime() - operand.getTime();
    if (op === '$gte') return diff >= 0;
    if (op === '$gt') return diff > 0;
    if (op === '$lte') return diff <= 0;
    return diff < 0;
  }
  if (typeof operand === 'number') {
    if (typeof actual !== 'number' || Number.isNaN(actual)) return false;
    if (op === '$gte') return actual >= operand;
    if (op === '$gt') return actual > operand;
    if (op === '$lte') return actual <= operand;
    return actual < operand;
  }
  throw new Error(`Mem: unsupported range operand for ${op}`);
}

function compareValues(left: unknown, right: unknown): number {
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    const a = left.toHexString();
    const b = right.toHexString();
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return (left ? 1 : 0) - (right ? 1 : 0);
  }
  throw new Error('Mem: unsupported sort comparison across types');
}

class Mem {
  constructor(
    private docs: Doc[],
    private fail: Fail = null,
  ) {}

  countDocuments(filter: Doc) {
    const exec = async () => {
      if (this.fail === 'count') throw new Error('count down');
      return this.docs.filter((doc) => matches(doc, filter)).length;
    };
    return { exec };
  }

  find(filter: Doc = {}) {
    let projection = '';
    let sort: Record<string, 1 | -1> = {};
    let skip = 0;
    let limit = Number.POSITIVE_INFINITY;
    let isLean = false;
    const chain = {
      select: (fields: string) => {
        projection = fields;
        return chain;
      },
      sort: (value: Record<string, 1 | -1>) => {
        sort = value;
        return chain;
      },
      skip: (value: number) => {
        skip = value;
        return chain;
      },
      limit: (value: number) => {
        limit = value;
        return chain;
      },
      lean: () => {
        isLean = true;
        return chain;
      },
      exec: async () => {
        if (this.fail === 'find') throw new Error('find down');
        const rows = this.docs
          .filter((doc) => matches(doc, filter))
          .sort((a, b) => compareSort(a, b, sort))
          .slice(skip, skip + limit)
          .map((doc) => {
            const projected = project(doc, projection);
            return isLean
              ? projected
              : (new MemDocument(projected) as unknown as Doc);
          });
        return rows;
      },
    };
    return chain;
  }

  updateOne(filter: Doc, update: Doc, options?: { upsert?: boolean }) {
    const exec = async () => {
      if (this.fail === 'updateOne') throw new Error('updateOne down');
      const index = this.docs.findIndex((doc) => matches(doc, filter));
      if (index >= 0) {
        const changed = applyUpdate(this.docs[index], update);
        return { matchedCount: 1, modifiedCount: changed ? 1 : 0 };
      }
      if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
      const created: Doc = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!key.startsWith('$')) created[key] = clone(value);
      }
      if (!created._id) created._id = new Types.ObjectId();
      applyUpdate(created, update);
      this.docs.push(created);
      return { matchedCount: 0, modifiedCount: 0 };
    };
    return { exec };
  }

  updateMany(filter: Doc, update: Doc, options?: { upsert?: boolean }) {
    const exec = async () => {
      if (this.fail === 'updateMany') throw new Error('updateMany down');
      let matchedCount = 0;
      let modifiedCount = 0;
      for (const doc of this.docs) {
        if (!matches(doc, filter)) continue;
        matchedCount += 1;
        if (applyUpdate(doc, update)) modifiedCount += 1;
      }
      if (matchedCount === 0 && options?.upsert) {
        const created: Doc = {};
        for (const [key, value] of Object.entries(filter)) {
          if (!key.startsWith('$')) created[key] = clone(value);
        }
        if (!created._id) created._id = new Types.ObjectId();
        applyUpdate(created, update);
        this.docs.push(created);
      }
      return { matchedCount, modifiedCount };
    };
    return { exec };
  }

  findOne(filter: Doc = {}) {
    let projection = '';
    let isLean = false;
    const chain = {
      select: (fields: string) => {
        projection = fields;
        return chain;
      },
      lean: () => {
        isLean = true;
        return chain;
      },
      exec: async () => {
        if (this.fail === 'findOne') throw new Error('findOne down');
        const row = this.docs.find((doc) => matches(doc, filter));
        if (!row) return null;
        const projected = project(row, projection);
        return isLean
          ? projected
          : (new MemDocument(projected) as unknown as Doc);
      },
    };
    return chain;
  }
}

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    if (key === '$or') {
      if (!Array.isArray(expected)) {
        throw new Error('Mem: $or expects an array');
      }
      if (!expected.some((clause) => matches(doc, clause as Doc))) return false;
      continue;
    }
    if (key.startsWith('$')) {
      throw new Error(`Mem: unsupported top-level filter operator ${key}`);
    }
    const hasOwn =
      Object.prototype.hasOwnProperty.call(doc, key) && doc[key] !== undefined;
    const actual = doc[key];
    if (expected === null) {
      if (actual != null) return false;
      continue;
    }
    if (expected instanceof RegExp) {
      expected.lastIndex = 0;
      if (typeof actual !== 'string' || !expected.test(actual)) return false;
      continue;
    }
    if (expected instanceof Date || expected instanceof Types.ObjectId) {
      if (!valuesEqual(actual, expected)) return false;
      continue;
    }
    if (typeof expected === 'object' && !Array.isArray(expected)) {
      const entries = Object.entries(expected as Doc);
      if (!entries.some(([op]) => op.startsWith('$'))) {
        throw new Error(`Mem: unsupported nested object filter for ${key}`);
      }
      for (const [op, operand] of entries) {
        switch (op) {
          case '$in': {
            if (!Array.isArray(operand)) {
              throw new Error('Mem: $in expects an array');
            }
            if (!operand.some((item) => valuesEqual(actual, item)))
              return false;
            break;
          }
          case '$nin': {
            if (!Array.isArray(operand)) {
              throw new Error('Mem: $nin expects an array');
            }
            if (operand.some((item) => valuesEqual(actual, item))) return false;
            break;
          }
          case '$eq': {
            if (!valuesEqual(actual, operand)) return false;
            break;
          }
          case '$ne': {
            if (valuesEqual(actual, operand)) return false;
            break;
          }
          case '$exists': {
            if (Boolean(operand) !== hasOwn) return false;
            break;
          }
          case '$gte':
          case '$gt':
          case '$lte':
          case '$lt': {
            if (!compareRange(actual, operand, op)) return false;
            break;
          }
          default:
            throw new Error(`Mem: unsupported operator ${op}`);
        }
      }
      continue;
    }
    if (typeof expected === 'object') {
      throw new Error(`Mem: unsupported array filter for ${key}`);
    }
    if (!valuesEqual(actual, expected)) return false;
  }
  return true;
}

function compareSort(a: Doc, b: Doc, sort: Record<string, 1 | -1>): number {
  for (const [key, dir] of Object.entries(sort)) {
    const left = a[key];
    const right = b[key];
    const leftNull = left == null;
    const rightNull = right == null;
    if (leftNull && rightNull) continue;
    // MongoDB BSON order puts missing/null lowest (first on +1, last on -1).
    if (leftNull) return -dir;
    if (rightNull) return dir;
    const cmp = compareValues(left, right);
    if (cmp !== 0) return cmp * dir;
  }
  return 0;
}

function project(doc: Doc, fields: string): Doc {
  const tokens = fields.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    const out: Doc = {};
    for (const [key, value] of Object.entries(doc)) {
      if (value !== undefined) out[key] = clone(value);
    }
    return out;
  }
  if (tokens.every((token) => token.startsWith('-'))) {
    const excluded = new Set(tokens.map((token) => token.slice(1)));
    const out: Doc = {};
    for (const [key, value] of Object.entries(doc)) {
      if (!excluded.has(key) && value !== undefined) out[key] = clone(value);
    }
    return out;
  }
  const excluded = new Set(
    tokens.filter((t) => t.startsWith('-')).map((t) => t.slice(1)),
  );
  const included = tokens.filter((t) => !t.startsWith('-'));
  const keys = excluded.has('_id') ? included : ['_id', ...included];
  const out: Doc = {};
  for (const key of keys) {
    if (key in doc && doc[key] !== undefined && !excluded.has(key)) {
      out[key] = clone(doc[key]);
    }
  }
  return out;
}

function applyUpdate(doc: Doc, update: Doc): boolean {
  for (const op of Object.keys(update)) {
    if (op !== '$set') {
      throw new Error(`Mem: unsupported update operator ${op}`);
    }
  }
  const set = update.$set as Doc | undefined;
  if (!set) return false;
  let changed = false;
  for (const [key, value] of Object.entries(set)) {
    if (!valuesEqual(doc[key], value)) changed = true;
    doc[key] = clone(value);
  }
  return changed;
}

function clone(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString());
  }
  if (Array.isArray(value)) return value.map((item) => clone(item));
  return value;
}

function harness(): InvolveXtraContractHarness {
  const shopDocs: Doc[] = [];
  const campaignDocs: Doc[] = [];
  const offerDocs: Doc[] = [];
  const feeDocs: Doc[] = [];
  const shops = new Mem(shopDocs);
  const campaigns = new Mem(campaignDocs);
  const offers = new Mem(offerDocs);
  const fees = new Mem(feeDocs);

  const broken = (fault: InvolveXtraStoreFault) => {
    switch (fault) {
      case 'fee-read':
        return new MongoInvolveXtraAdapter(
          shops as never,
          campaigns as never,
          offers as never,
          new Mem(feeDocs, 'findOne') as never,
        );
      case 'shop-count':
        return new MongoInvolveXtraAdapter(
          new Mem(shopDocs, 'count') as never,
          campaigns as never,
          offers as never,
          fees as never,
        );
      case 'shop-find':
        return new MongoInvolveXtraAdapter(
          new Mem(shopDocs, 'find') as never,
          campaigns as never,
          offers as never,
          fees as never,
        );
      case 'shop-upsert':
        return new MongoInvolveXtraAdapter(
          new Mem(shopDocs, 'updateOne') as never,
          campaigns as never,
          offers as never,
          fees as never,
        );
      case 'shop-soft-delete':
        return new MongoInvolveXtraAdapter(
          new Mem(shopDocs, 'updateMany') as never,
          campaigns as never,
          offers as never,
          fees as never,
        );
      case 'campaign-count':
        return new MongoInvolveXtraAdapter(
          shops as never,
          new Mem(campaignDocs, 'count') as never,
          offers as never,
          fees as never,
        );
      case 'campaign-find':
        return new MongoInvolveXtraAdapter(
          shops as never,
          new Mem(campaignDocs, 'find') as never,
          offers as never,
          fees as never,
        );
      case 'campaign-upsert':
        return new MongoInvolveXtraAdapter(
          shops as never,
          new Mem(campaignDocs, 'updateOne') as never,
          offers as never,
          fees as never,
        );
      case 'campaign-soft-delete':
        return new MongoInvolveXtraAdapter(
          shops as never,
          new Mem(campaignDocs, 'updateMany') as never,
          offers as never,
          fees as never,
        );
      case 'offer-read':
        return new MongoInvolveXtraAdapter(
          shops as never,
          campaigns as never,
          new Mem(offerDocs, 'findOne') as never,
          fees as never,
        );
      default: {
        const exhaustive: never = fault;
        return exhaustive;
      }
    }
  };

  return {
    port: () =>
      new MongoInvolveXtraAdapter(
        shops as never,
        campaigns as never,
        offers as never,
        fees as never,
      ),
    reset: async () => {
      shopDocs.length = 0;
      campaignDocs.length = 0;
      offerDocs.length = 0;
      feeDocs.length = 0;
    },
    seedShop: async (doc) => {
      shopDocs.push(withObjectId(doc, ['_id', 'offerId']));
    },
    seedCampaign: async (doc) => {
      campaignDocs.push(withObjectId(doc, ['_id', 'offerId']));
    },
    seedOffer: async (doc) => {
      offerDocs.push(withObjectId(doc, ['_id']));
    },
    seedFee: async (doc) => {
      feeDocs.push(withObjectId(doc, ['_id']));
    },
    shops: async () => shopDocs.map((doc) => ({ ...doc })),
    campaigns: async () => campaignDocs.map((doc) => ({ ...doc })),
    offers: async () => offerDocs.map((doc) => ({ ...doc })),
    broken,
    absentFeePort: () =>
      new MongoInvolveXtraAdapter(
        shops as never,
        campaigns as never,
        offers as never,
        undefined,
      ),
  };
}

describeInvolveXtraPortContract('in-memory stand-in', harness);
