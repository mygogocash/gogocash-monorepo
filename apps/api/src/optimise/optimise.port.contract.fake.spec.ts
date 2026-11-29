import { type Model, Types } from 'mongoose';

import type { Deeplink } from 'src/involve/schemas/deeplink.schema';
import type { Offer } from 'src/offer/schemas/offer.schema';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import type { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';

import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';

import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import {
  describeOptimisePortContract,
  type OptimiseContractHarness,
  type OptimiseStoreFault,
} from './optimise.port.contract';

/**
 * #6397 Part 3: the same Mongo adapter, on in-memory stand-ins, so CI runs
 * the contract without a replica set. The stand-ins answer the chains the
 * catalogue helpers already call. They are not a second port.
 */
type Doc = Record<string, unknown>;
type FailOp = 'findOne' | 'updateOne' | 'create';

class MemoryModel {
  constructor(
    private readonly docs: Doc[],
    private readonly fail: FailOp | null = null,
  ) {}

  findOne(filter: Doc = {}): {
    select: (fields: string) => ReturnType<MemoryModel['findOne']>;
    lean: () => Promise<Doc | null> & { exec: () => Promise<Doc | null> };
    exec: () => Promise<Doc | null>;
  } {
    const rejected = (): Promise<Doc | null> & {
      exec: () => Promise<Doc | null>;
    } => {
      const promise = Promise.reject(
        new Error('optimise findOne down'),
      ) as Promise<Doc | null> & { exec: () => Promise<Doc | null> };
      promise.exec = () => promise;
      return promise;
    };
    const query = {
      select: (fields: string) => {
        selected = fields;
        return query;
      },
      lean: () => {
        if (this.fail === 'findOne') return rejected();
        const row = this.docs.find((doc) => matches(doc, filter)) ?? null;
        const promise = Promise.resolve(
          row ? project(row, selected) : null,
        ) as Promise<Doc | null> & { exec: () => Promise<Doc | null> };
        promise.exec = () => promise;
        return promise;
      },
      exec: () => query.lean(),
    };
    let selected: string | undefined;
    return query;
  }

  find(filter: Doc = {}, projection?: string): { lean: () => Promise<Doc[]> } {
    const rows = this.docs
      .filter((doc) => matches(doc, filter))
      .map((doc) => project(doc, projection));
    return { lean: () => Promise.resolve(rows) };
  }

  updateOne(
    filter: Doc,
    update: Doc,
    options?: { upsert?: boolean },
  ): Promise<{ matchedCount: number; upsertedId: unknown }> & {
    exec: () => Promise<{ matchedCount: number; upsertedId: unknown }>;
  } {
    let pending:
      Promise<{ matchedCount: number; upsertedId: unknown }> | undefined;
    const start = () => {
      pending ??= Promise.resolve().then(() => {
        if (this.fail === 'updateOne')
          throw new Error('optimise updateOne down');
        return this.applyOne(filter, update, options?.upsert === true);
      });
      return pending;
    };
    const promise = start() as Promise<{
      matchedCount: number;
      upsertedId: unknown;
    }> & {
      exec: () => Promise<{ matchedCount: number; upsertedId: unknown }>;
    };
    promise.exec = () => start();
    return promise;
  }

  updateMany(filter: Doc, update: Doc): Promise<{ matchedCount: number }> {
    let matched = 0;
    for (const doc of this.docs) {
      if (!matches(doc, filter)) continue;
      applyUpdate(doc, update, false);
      matched += 1;
    }
    return Promise.resolve({ matchedCount: matched });
  }

  create(doc: Doc): Promise<Doc> {
    if (this.fail === 'create')
      return Promise.reject(new Error('optimise create down'));
    const stored = copyDoc(doc);
    if (stored._id == null) stored._id = new Types.ObjectId().toHexString();
    this.docs.push(stored);
    return Promise.resolve(stored);
  }

  private applyOne(
    filter: Doc,
    update: Doc,
    upsert: boolean,
  ): { matchedCount: number; upsertedId: unknown } {
    const index = this.docs.findIndex((doc) => matches(doc, filter));
    if (index >= 0) {
      applyUpdate(this.docs[index], update, false);
      return { matchedCount: 1, upsertedId: null };
    }
    if (!upsert) return { matchedCount: 0, upsertedId: null };
    const created: Doc = {};
    for (const [key, value] of Object.entries(filter)) {
      if (key.startsWith('$') || isOperator(value)) continue;
      created[key] = copyValue(value);
    }
    if (created._id == null) created._id = new Types.ObjectId().toHexString();
    applyUpdate(created, update, true);
    this.docs.push(created);
    return { matchedCount: 0, upsertedId: created._id };
  }
}

function hideAt(model: MemoryModel, step: 1 | 2 | 3): MemoryModel {
  let writes = 0;
  return new Proxy(model, {
    get(target, prop, receiver) {
      if (prop === 'updateMany') {
        return (...args: unknown[]) => {
          writes += 1;
          if (writes === step) return Promise.reject(new Error(`hide-${step}`));
          return (target.updateMany as (...a: unknown[]) => unknown).apply(
            target,
            args,
          );
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function adapter(
  offers: MemoryModel,
  links: MemoryModel,
  baselines: MemoryModel | undefined,
  fees: MemoryModel | undefined,
): MongoOptimiseAdapter {
  // #6398 Part 7a: the baseline, the hide sweep and the cap-currency guard
  // reach these stand-ins through the catalogue port. No baseline store is
  // the port left out, which the helpers read as unavailable.
  const catalogue = baselines
    ? new MongoAffiliateCatalogueAdapter(
        offers as unknown as Model<Offer>,
        baselines as unknown as Model<PartnerFeedBaseline>,
      )
    : (undefined as unknown as AffiliateCataloguePort);
  return new MongoOptimiseAdapter(
    offers as unknown as Model<Offer>,
    links as unknown as Model<Deeplink>,
    catalogue,
    fees as unknown as Model<FeeRate> | undefined,
  );
}

function harness(): OptimiseContractHarness {
  const offers: Doc[] = [];
  const links: Doc[] = [];
  const baselines: Doc[] = [];
  const fees: Doc[] = [];
  const offerModel = () => new MemoryModel(offers);
  const linkModel = (fail: FailOp | null = null) =>
    new MemoryModel(links, fail);
  const baselineModel = (fail: FailOp | null = null) =>
    new MemoryModel(baselines, fail);
  const feeModel = (fail: FailOp | null = null) => new MemoryModel(fees, fail);
  const broken = (fault: OptimiseStoreFault): MongoOptimiseAdapter => {
    if (fault === 'hide-1' || fault === 'hide-2' || fault === 'hide-3') {
      const step = Number(fault.slice(-1)) as 1 | 2 | 3;
      return adapter(
        hideAt(offerModel(), step),
        linkModel(),
        baselineModel(),
        feeModel(),
      );
    }
    if (fault === 'fee-read') {
      return adapter(
        offerModel(),
        linkModel(),
        baselineModel(),
        feeModel('findOne'),
      );
    }
    if (fault === 'baseline-read') {
      return adapter(
        offerModel(),
        linkModel(),
        baselineModel('findOne'),
        feeModel(),
      );
    }
    if (fault === 'verdict-write') {
      return adapter(
        offerModel(),
        linkModel(),
        baselineModel('updateOne'),
        feeModel(),
      );
    }
    if (fault === 'link-read') {
      return adapter(
        offerModel(),
        linkModel('findOne'),
        baselineModel(),
        feeModel(),
      );
    }
    if (fault === 'link-insert') {
      return adapter(
        offerModel(),
        linkModel('create'),
        baselineModel(),
        feeModel(),
      );
    }
    if (fault === 'tap') {
      return adapter(
        offerModel(),
        linkModel('updateOne'),
        baselineModel(),
        feeModel(),
      );
    }
    const offerFail = fault === 'offer-read' ? 'findOne' : 'updateOne';
    return adapter(
      new MemoryModel(offers, offerFail),
      linkModel(),
      baselineModel(),
      feeModel(),
    );
  };
  return {
    port: () => adapter(offerModel(), linkModel(), baselineModel(), feeModel()),
    reset: async () => {
      offers.length = 0;
      links.length = 0;
      baselines.length = 0;
      fees.length = 0;
    },
    seedOffer: async (doc) => {
      offers.push(copyDoc(doc));
    },
    seedBaseline: async (doc) => {
      baselines.push(copyDoc(doc));
    },
    seedLink: async (doc) => {
      links.push(copyDoc(doc));
    },
    seedFee: async (doc) => {
      fees.push(copyDoc(doc));
    },
    offers: async () => offers.map((doc) => copyDoc(doc)),
    baselines: async () => baselines.map((doc) => copyDoc(doc)),
    links: async () => links.map((doc) => copyDoc(doc)),
    broken,
    absentFeePort: () =>
      adapter(offerModel(), linkModel(), baselineModel(), undefined),
    absentBaselinePort: () =>
      adapter(offerModel(), linkModel(), undefined, feeModel()),
  };
}

describeOptimisePortContract('in-memory stand-in', harness);

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$nor') {
      const clauses = expected as Doc[];
      if (clauses.some((clause) => matches(doc, clause))) return false;
      continue;
    }
    if (key === '$and') {
      const clauses = expected as Doc[];
      if (!clauses.every((clause) => matches(doc, clause))) return false;
      continue;
    }
    if (!matchValue(readPath(doc, key), expected)) return false;
  }
  return true;
}

function matchValue(actual: unknown, expected: unknown): boolean {
  if (isOperator(expected)) {
    const op = expected as Doc;
    if ('$ne' in op) return !same(actual, op.$ne);
    if ('$nin' in op)
      return !(op.$nin as unknown[]).some((item) => same(actual, item));
    if ('$in' in op) {
      return (op.$in as unknown[]).some((item) =>
        item === null ? actual == null : same(actual, item),
      );
    }
    if ('$gt' in op)
      return typeof actual === 'number' && actual > (op.$gt as number);
    if ('$not' in op) return !matchValue(actual, op.$not);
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
  if (isObjectId(left) || isObjectId(right))
    return idText(left) === idText(right);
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

function idText(value: unknown): string {
  if (isObjectId(value))
    return (value as { toHexString: () => string }).toHexString();
  return typeof value === 'string' ? value : String(value);
}

function readPath(doc: Doc, path: string): unknown {
  let current: unknown = doc;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Doc)[part];
  }
  return current;
}

function applyUpdate(doc: Doc, update: Doc, inserting: boolean): void {
  const set = update.$set as Doc | undefined;
  const setOnInsert = update.$setOnInsert as Doc | undefined;
  const unset = update.$unset as Doc | undefined;
  const push = update.$push as Doc | undefined;
  if (inserting && setOnInsert) {
    for (const [key, value] of Object.entries(setOnInsert))
      doc[key] = copyValue(value);
  }
  if (set) {
    for (const [key, value] of Object.entries(set)) doc[key] = copyValue(value);
  }
  if (unset) {
    for (const key of Object.keys(unset)) delete doc[key];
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

function project(doc: Doc, spec: string | undefined): Doc {
  if (!spec) return copyDoc(doc);
  const out: Doc = {};
  for (const key of spec.split(/\s+/)) {
    if (!key) continue;
    if (Object.prototype.hasOwnProperty.call(doc, key))
      out[key] = copyValue(doc[key]);
  }
  return out;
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
