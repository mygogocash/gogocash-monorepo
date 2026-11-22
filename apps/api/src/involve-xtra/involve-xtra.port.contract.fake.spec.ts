import { Types } from 'mongoose';

import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import {
  describeInvolveXtraPortContract,
  type InvolveXtraContractHarness,
  type InvolveXtraStoreFault,
} from './involve-xtra.port.contract';

type Doc = Record<string, unknown>;
type Fail = 'count' | 'find' | 'findOne' | 'updateOne' | 'updateMany' | null;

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
      lean: () => chain,
      exec: async () => {
        if (this.fail === 'find') throw new Error('find down');
        const rows = this.docs
          .filter((doc) => matches(doc, filter))
          .sort((a, b) => compareSort(a, b, sort))
          .slice(skip, skip + limit)
          .map((doc) => project(doc, projection));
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
        applyUpdate(this.docs[index], update);
        return;
      }
      if (!options?.upsert) return;
      const created: Doc = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!key.startsWith('$')) created[key] = clone(value);
      }
      if (!created._id) created._id = new Types.ObjectId();
      applyUpdate(created, update);
      this.docs.push(created);
    };
    return { exec };
  }

  updateMany(filter: Doc, update: Doc) {
    const exec = async () => {
      if (this.fail === 'updateMany') throw new Error('updateMany down');
      let modified = 0;
      for (const doc of this.docs) {
        if (!matches(doc, filter)) continue;
        applyUpdate(doc, update);
        modified += 1;
      }
      return { modifiedCount: modified };
    };
    return { exec };
  }

  findOne(filter: Doc = {}) {
    let projection = '';
    const chain = {
      select: (fields: string) => {
        projection = fields;
        return chain;
      },
      lean: () => chain,
      exec: async () => {
        if (this.fail === 'findOne') throw new Error('findOne down');
        const row = this.docs.find((doc) => matches(doc, filter));
        return row ? project(row, projection) : null;
      },
    };
    return chain;
  }
}

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    if (key === '$or' && Array.isArray(expected)) {
      if (!expected.some((clause) => matches(doc, clause as Doc))) return false;
      continue;
    }
    if (key.startsWith('$')) continue;
    const actual = doc[key];
    if (expected instanceof RegExp) {
      if (typeof actual !== 'string' || !expected.test(actual)) return false;
      continue;
    }
    if (
      expected !== null &&
      typeof expected === 'object' &&
      !Array.isArray(expected) &&
      !('$in' in (expected as Doc)) &&
      !('$nin' in (expected as Doc))
    ) {
      if (!matches(actual as Doc, expected as Doc)) return false;
      continue;
    }
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '$in' in (expected as Doc)
    ) {
      const values = (expected as Doc).$in as unknown[];
      if (!values.some((item) => item === actual)) return false;
      continue;
    }
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '$nin' in expected
    ) {
      const values = (expected as Doc).$nin as unknown[];
      if (values.some((item) => item === actual)) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function compareSort(a: Doc, b: Doc, sort: Record<string, 1 | -1>): number {
  for (const [key, dir] of Object.entries(sort)) {
    const left = a[key];
    const right = b[key];
    if (left === right) continue;
    if (left == null) return dir;
    if (right == null) return -dir;
    if (left < right) return -dir;
    if (left > right) return dir;
  }
  return 0;
}

function project(doc: Doc, fields: string): Doc {
  if (!fields) return { ...doc };
  const out: Doc = {};
  for (const key of fields.split(/\s+/)) {
    if (key && key in doc) out[key] = clone(doc[key]);
  }
  return out;
}

function applyUpdate(doc: Doc, update: Doc): void {
  const set = update.$set as Doc | undefined;
  if (!set) return;
  for (const [key, value] of Object.entries(set)) doc[key] = clone(value);
}

function clone(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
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
      shopDocs.push({
        ...doc,
        _id:
          typeof doc._id === 'string' ? new Types.ObjectId(doc._id) : doc._id,
      });
    },
    seedCampaign: async (doc) => {
      campaignDocs.push({
        ...doc,
        _id:
          typeof doc._id === 'string' ? new Types.ObjectId(doc._id) : doc._id,
      });
    },
    seedOffer: async (doc) => {
      offerDocs.push({
        ...doc,
        _id:
          typeof doc._id === 'string' ? new Types.ObjectId(doc._id) : doc._id,
      });
    },
    seedFee: async (doc) => {
      feeDocs.push({ ...doc });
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
