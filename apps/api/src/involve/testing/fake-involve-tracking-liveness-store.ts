import { Types } from 'mongoose';

import type { TrackingLivenessStoreFault } from '../involve-tracking-liveness.port.contract';

type Doc = Record<string, unknown>;

function lazyPromise<T>(run: () => Promise<T>): Promise<T> {
  return {
    then(onFulfilled, onRejected) {
      return run().then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return run().catch(onRejected);
    },
    finally(onFinally) {
      return run().finally(onFinally);
    },
    [Symbol.toStringTag]: 'Promise',
  } as Promise<T>;
}

function eqFilter(doc: Doc, filter: Doc): boolean {
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') {
      const clauses = value as Doc[];
      if (!clauses.every((clause) => eqFilter(doc, clause))) return false;
      continue;
    }
    const stored = doc[key];
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      !(value instanceof Types.ObjectId)
    ) {
      const op = value as Doc;
      if ('$ne' in op) {
        if (stored === op.$ne) return false;
        continue;
      }
      if ('$nin' in op) {
        const banned = op.$nin as unknown[];
        if (banned.includes(stored)) return false;
        continue;
      }
      if ('$exists' in op) {
        const has = key in doc && doc[key] !== undefined;
        if (op.$exists ? !has : has) return false;
        continue;
      }
      if (!eqFilter(doc, op)) return false;
      continue;
    }
    if (value instanceof Types.ObjectId) {
      if (String(stored) !== String(value)) return false;
      continue;
    }
    if (stored !== value) return false;
  }
  return true;
}

export class FakeOfferCollection {
  constructor(
    private docs: Doc[] = [],
    private fail: 'read' | 'write' | 'aggregate-sync' | null = null,
    private onCommand?: (label: string) => void,
  ) {}

  reset(docs: Doc[] = []): void {
    this.docs = docs.map((d) => ({ ...d }));
  }

  setCommandRecorder(recorder?: (label: string) => void): void {
    this.onCommand = recorder;
  }

  withFault(fault: TrackingLivenessStoreFault | null): FakeOfferCollection {
    const next = new FakeOfferCollection(this.docs, null, this.onCommand);
    if (fault === 'offer-read') next.fail = 'read';
    if (fault === 'offer-write') next.fail = 'write';
    if (fault === 'offer-aggregate-sync') next.fail = 'aggregate-sync';
    return next;
  }

  countDocuments(filter: Doc): Promise<number> {
    return lazyPromise(() => {
      const label =
        filter.partner_availability === 'unavailable'
          ? 'countCatalogOffers:unavailable'
          : 'countCatalogOffers:total';
      this.onCommand?.(label);
      if (this.fail === 'read')
        return Promise.reject(new Error('offer read down'));
      return Promise.resolve(
        this.docs.filter((d) => eqFilter(d, filter)).length,
      );
    });
  }

  findById(id: Types.ObjectId): { lean: () => Promise<Doc | null> } {
    if (this.fail === 'read') {
      return { lean: () => Promise.reject(new Error('offer read down')) };
    }
    const row = this.docs.find((d) => String(d._id) === String(id)) ?? null;
    return { lean: () => Promise.resolve(row) };
  }

  updateOne(
    filter: Doc,
    update: Doc,
  ): Promise<{ matchedCount: number; n: number }> {
    if (this.fail === 'write')
      return Promise.reject(new Error('offer write down'));
    const idx = this.docs.findIndex((d) => eqFilter(d, filter));
    if (idx < 0) return Promise.resolve({ matchedCount: 0, n: 0 });
    const $set = (update.$set ?? {}) as Doc;
    this.docs[idx] = { ...this.docs[idx], ...$set };
    return Promise.resolve({ matchedCount: 1, n: 1 });
  }

  find(filter: Doc): {
    select: () => ReturnType<FakeOfferCollection['find']>;
    lean: () => Promise<Doc[]>;
  } {
    if (this.fail === 'read') {
      return {
        select: () => this.find(filter),
        lean: () => Promise.reject(new Error('offer read down')),
      };
    }
    const rows = this.docs.filter((d) => eqFilter(d, filter));
    return {
      select: () => this.find(filter),
      lean: () => Promise.resolve(rows),
    };
  }

  aggregate(pipeline: Doc[]): Promise<Doc[]> {
    if (this.fail === 'aggregate-sync') {
      throw new Error('offer aggregate sync down');
    }
    return lazyPromise(() => {
      const hasGroup = pipeline.some(
        (stage) =>
          (stage as { $group?: { _id?: unknown } }).$group?._id ===
          '$tracking_hop_class',
      );
      this.onCommand?.(hasGroup ? 'groupHopClassCounts' : 'listHealthPage');
      if (this.fail === 'read') {
        return Promise.reject(new Error('offer read down'));
      }
      return Promise.resolve(this.docs);
    });
  }

  snapshot(): Doc[] {
    return this.docs.map((d) => ({ ...d }));
  }
}

export class FakeRunCollection {
  constructor(
    private docs: Doc[] = [],
    private fail: 'read' | 'write' | 'index' | 'findOne-sync' | null = null,
    private onCommand?: (label: string) => void,
  ) {}

  reset(docs: Doc[] = []): void {
    this.docs = docs.map((d) => ({ ...d }));
  }

  setCommandRecorder(recorder?: (label: string) => void): void {
    this.onCommand = recorder;
  }

  withFault(fault: TrackingLivenessStoreFault | null): FakeRunCollection {
    const next = new FakeRunCollection(this.docs, null, this.onCommand);
    if (fault === 'run-read') next.fail = 'read';
    if (fault === 'run-write') next.fail = 'write';
    if (fault === 'run-index') next.fail = 'index';
    if (fault === 'run-findOne-sync') next.fail = 'findOne-sync';
    return next;
  }

  createIndexes(): Promise<void> {
    if (this.fail === 'index') return Promise.reject(new Error('index down'));
    return Promise.resolve();
  }

  findById(id: Types.ObjectId): { lean: () => Promise<Doc | null> } {
    if (this.fail === 'read') {
      return { lean: () => Promise.reject(new Error('run read down')) };
    }
    const row = this.docs.find((d) => String(d._id) === String(id)) ?? null;
    return { lean: () => Promise.resolve(row) };
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    opts?: { sort?: Doc },
  ): Promise<Doc | null> {
    if (this.fail === 'write') throw new Error('run write down');
    const queued = this.docs
      .filter((d) => eqFilter(d, filter))
      .sort((a, b) => {
        if (!opts?.sort?.createdAt) return 0;
        return (
          new Date(String(a.createdAt)).getTime() -
          new Date(String(b.createdAt)).getTime()
        );
      });
    const target = queued[0];
    if (!target) return null;
    const $set = (update.$set ?? {}) as Doc;
    Object.assign(target, $set);
    return { ...target };
  }

  async create(doc: Doc): Promise<Doc> {
    if (this.fail === 'write') throw new Error('run write down');
    const row = { _id: new Types.ObjectId(), ...doc };
    this.docs.push(row);
    return row;
  }

  findOne(filter: Doc): {
    sort: () => ReturnType<FakeRunCollection['findOne']>;
    select: () => ReturnType<FakeRunCollection['findOne']>;
    lean: () => Promise<Doc | null>;
  } {
    if (this.fail === 'findOne-sync') {
      throw new Error('run findOne sync down');
    }
    if (this.fail === 'read') {
      return {
        sort: () => this.findOne(filter),
        select: () => this.findOne(filter),
        lean: () => Promise.reject(new Error('run read down')),
      };
    }
    const row = this.docs.find((d) => eqFilter(d, filter)) ?? null;
    return {
      sort: () => this.findOne(filter),
      select: () => this.findOne(filter),
      lean: () =>
        lazyPromise(() => {
          this.onCommand?.('findLastSucceededCatalogProbe');
          return Promise.resolve(row);
        }),
    };
  }

  updateOne(filter: Doc, update: Doc): Promise<void> {
    if (this.fail === 'write')
      return Promise.reject(new Error('run write down'));
    const idx = this.docs.findIndex((d) => eqFilter(d, filter));
    if (idx >= 0) {
      const $set = (update.$set ?? {}) as Doc;
      this.docs[idx] = { ...this.docs[idx], ...$set };
    }
    return Promise.resolve();
  }

  updateMany(filter: Doc, update: Doc): Promise<void> {
    if (this.fail === 'write')
      return Promise.reject(new Error('run write down'));
    const $set = (update.$set ?? {}) as Doc;
    for (const doc of this.docs) {
      if (eqFilter(doc, filter)) Object.assign(doc, $set);
    }
    return Promise.resolve();
  }

  snapshot(): Doc[] {
    return this.docs.map((d) => ({ ...d }));
  }
}
