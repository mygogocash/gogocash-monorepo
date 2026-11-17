import { type Model, Types } from 'mongoose';

import type { Deeplink } from 'src/involve/schemas/deeplink.schema';
import type { Offer } from 'src/offer/schemas/offer.schema';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { MongoImpactAdapter } from './impact.mongo.adapter';
import {
  describeImpactPortContract,
  type ImpactContractHarness,
  type ImpactStoreFault,
} from './impact.port.contract';

/**
 * #6398 Part 3: the same Mongo adapter, on in-memory stand-ins, so CI runs
 * the contract without a replica set. The stand-ins answer the chains the
 * adapter and the fee helpers call. They are not a second port. They ignore
 * `timestamps`, and they cannot enforce a unique index, so the real MongoDB
 * run is the only proof of those two.
 */
type Doc = Record<string, unknown>;
type FailOp = 'find' | 'findOne' | 'updateOne';

type Chain<T> = {
  select: (fields: string) => Chain<T>;
  limit: (count: number) => Chain<T>;
  lean: () => Chain<T>;
  exec: () => Promise<T>;
  then: Promise<T>['then'];
};

class MemoryModel {
  constructor(
    private readonly docs: Doc[],
    private readonly fail: FailOp | null = null,
  ) {}

  find(filter: Doc = {}): Chain<Doc[]> {
    return this.chain<Doc[]>('find', (fields, count) =>
      this.docs
        .filter((doc) => matches(doc, filter))
        .slice(0, count)
        .map((doc) => project(doc, fields)),
    );
  }

  findOne(filter: Doc = {}): Chain<Doc | null> {
    return this.chain<Doc | null>('findOne', (fields) => {
      const row = this.docs.find((doc) => matches(doc, filter));
      return row ? project(row, fields) : null;
    });
  }

  updateOne(
    filter: Doc,
    update: Doc,
    options?: { upsert?: boolean },
  ): Promise<{
    matchedCount: number;
    modifiedCount: number;
    upsertedId: unknown;
  }> {
    return Promise.resolve().then(() => {
      if (this.fail === 'updateOne') throw new Error('impact updateOne down');
      const index = this.docs.findIndex((doc) => matches(doc, filter));
      if (index >= 0) {
        const before = copyDoc(this.docs[index]);
        applyUpdate(this.docs[index], update);
        const changed =
          JSON.stringify(plainJson(before)) !==
          JSON.stringify(plainJson(this.docs[index]));
        return {
          matchedCount: 1,
          modifiedCount: changed ? 1 : 0,
          upsertedId: null,
        };
      }
      if (options?.upsert !== true) {
        return { matchedCount: 0, modifiedCount: 0, upsertedId: null };
      }
      const created: Doc = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!isOperator(value)) created[key] = copyValue(value);
      }
      created._id = new Types.ObjectId();
      applyUpdate(created, update);
      this.docs.push(created);
      return { matchedCount: 0, modifiedCount: 0, upsertedId: created._id };
    });
  }

  private chain<T>(
    op: FailOp,
    read: (fields: string | undefined, count: number) => T,
  ): Chain<T> {
    let fields: string | undefined;
    let count = Number.POSITIVE_INFINITY;
    const run = (): Promise<T> =>
      Promise.resolve().then(() => {
        if (this.fail === op) throw new Error(`impact ${op} down`);
        return read(fields, count);
      });
    const query: Chain<T> = {
      select: (spec) => {
        fields = spec;
        return query;
      },
      limit: (n) => {
        count = n;
        return query;
      },
      lean: () => query,
      exec: run,
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return query;
  }
}

function adapter(
  offers: MemoryModel,
  links: MemoryModel,
  fees: MemoryModel | undefined,
): MongoImpactAdapter {
  return new MongoImpactAdapter(
    offers as unknown as Model<Offer>,
    links as unknown as Model<Deeplink>,
    fees as unknown as Model<FeeRate> | undefined,
  );
}

function harness(): ImpactContractHarness {
  const offers: Doc[] = [];
  const links: Doc[] = [];
  const fees: Doc[] = [];
  const offerModel = (fail: FailOp | null = null) =>
    new MemoryModel(offers, fail);
  const linkModel = (fail: FailOp | null = null) =>
    new MemoryModel(links, fail);
  const feeModel = (fail: FailOp | null = null) => new MemoryModel(fees, fail);
  const broken = (fault: ImpactStoreFault): MongoImpactAdapter => {
    if (fault === 'fee-read') {
      return adapter(offerModel(), linkModel(), feeModel('findOne'));
    }
    if (fault === 'receipt') {
      return adapter(offerModel(), linkModel('updateOne'), feeModel());
    }
    if (fault === 'stored-read') {
      return adapter(offerModel('find'), linkModel(), feeModel());
    }
    if (fault === 'refresh') {
      return adapter(offerModel('updateOne'), linkModel(), feeModel());
    }
    return adapter(offerModel('findOne'), linkModel(), feeModel());
  };
  return {
    port: () => adapter(offerModel(), linkModel(), feeModel()),
    reset: async () => {
      offers.length = 0;
      links.length = 0;
      fees.length = 0;
    },
    seedOffer: async (doc) => {
      offers.push(storedDoc(doc, ['_id']));
    },
    seedOffers: async (docs) => {
      for (const doc of docs) offers.push(storedDoc(doc, ['_id']));
    },
    seedLink: async (doc) => {
      links.push(storedDoc(doc, ['_id', 'user_id']));
    },
    seedFee: async (doc) => {
      fees.push(copyDoc(doc));
    },
    offers: async () => offers.map((doc) => copyDoc(doc)),
    links: async () => links.map((doc) => copyDoc(doc)),
    broken,
    absentFeePort: () => adapter(offerModel(), linkModel(), undefined),
  };
}

describeImpactPortContract('in-memory stand-in', harness);

/** A stored copy, with the 24-hex ids as ObjectIds as the real collection holds them. */
function storedDoc(doc: Doc, idKeys: readonly string[]): Doc {
  const stored = copyDoc(doc);
  for (const key of idKeys) {
    const value = stored[key];
    if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value)) {
      stored[key] = new Types.ObjectId(value);
    }
  }
  if (stored._id == null) stored._id = new Types.ObjectId();
  return stored;
}

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (!matchValue(doc[key], expected)) return false;
  }
  return true;
}

function matchValue(actual: unknown, expected: unknown): boolean {
  if (isOperator(expected)) {
    const op = expected as Doc;
    if ('$ne' in op) return !same(actual, op.$ne);
    return false;
  }
  return same(actual, expected);
}

function isOperator(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || value instanceof Date)
    return false;
  if (Array.isArray(value) || isObjectId(value)) return false;
  const keys = Object.keys(value as object);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function same(left: unknown, right: unknown): boolean {
  if (isObjectId(left) !== isObjectId(right)) return false;
  if (isObjectId(left))
    return (
      (left as { toHexString: () => string }).toHexString() ===
      (right as { toHexString: () => string }).toHexString()
    );
  if (left instanceof Date && right instanceof Date)
    return left.getTime() === right.getTime();
  return left === right;
}

function isObjectId(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function applyUpdate(doc: Doc, update: Doc): void {
  const set = update.$set as Doc | undefined;
  const push = update.$push as Doc | undefined;
  if (set) {
    for (const [key, value] of Object.entries(set)) doc[key] = copyValue(value);
  }
  if (push) {
    for (const [key, value] of Object.entries(push)) {
      const current = doc[key];
      const next = Array.isArray(current) ? current.slice() : [];
      next.push(copyValue(value));
      doc[key] = next;
    }
  }
}

/** The named fields of a row, `_id` included only when named or when there is no list. */
function project(doc: Doc, spec: string | undefined): Doc {
  if (!spec) return copyDoc(doc);
  const out: Doc = {};
  const names = spec.split(/\s+/).filter(Boolean);
  if (Object.prototype.hasOwnProperty.call(doc, '_id'))
    out._id = copyValue(doc._id);
  for (const key of names) {
    if (Object.prototype.hasOwnProperty.call(doc, key))
      out[key] = copyValue(doc[key]);
  }
  return out;
}

function plainJson(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.getTime() };
  if (isObjectId(value))
    return (value as { toHexString: () => string }).toHexString();
  if (Array.isArray(value)) return value.map((item) => plainJson(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, plainJson(item)]),
    );
  }
  return value;
}

function copyDoc(doc: Doc): Doc {
  return copyValue(doc) as Doc;
}

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => copyValue(item));
  if (isObjectId(value) || value === null || typeof value !== 'object')
    return value;
  const out: Doc = {};
  for (const [key, item] of Object.entries(value as Doc))
    out[key] = copyValue(item);
  return out;
}
