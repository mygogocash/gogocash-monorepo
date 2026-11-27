import { Types } from 'mongoose';

import type { TrackingLivenessStoreFault } from '../involve-tracking-liveness.port.contract';

type Doc = Record<string, unknown>;

class FakeHydratedRunDoc {
  [key: string]: unknown;

  constructor(private readonly raw: Doc) {
    Object.assign(this, raw);
  }

  toObject(): Doc {
    return { ...this.raw };
  }
}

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

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    if (a == null || b == null) return false;
    return String(a) === String(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function matchesNullOrEqual(stored: unknown, target: unknown): boolean {
  if (target === null) return stored === null || stored === undefined;
  return valuesEqual(stored, target);
}

function toComparable(value: unknown): number | string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  throw new Error(`Fake store cannot compare value of type ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const ca = toComparable(a);
  const cb = toComparable(b);
  if (ca === null && cb === null) return 0;
  if (ca === null) return -1;
  if (cb === null) return 1;
  if (typeof ca === 'number' && typeof cb === 'number') return ca - cb;
  if (typeof ca === 'string' && typeof cb === 'string') {
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  }
  throw new Error(`Fake store cannot compare ${typeof ca} with ${typeof cb}`);
}

function matchesType(stored: unknown, expectedType: unknown): boolean {
  if (expectedType === 'string') return typeof stored === 'string';
  if (expectedType === 'number') return typeof stored === 'number';
  if (expectedType === 'bool') return typeof stored === 'boolean';
  if (expectedType === 'null') return stored === null;
  if (expectedType === 'object') {
    return (
      stored !== null && typeof stored === 'object' && !Array.isArray(stored)
    );
  }
  throw new Error(`Fake store unsupported $type: ${String(expectedType)}`);
}

function matchesFieldOperator(doc: Doc, key: string, op: Doc): boolean {
  const stored = doc[key];
  const opKeys = Object.keys(op);
  if (opKeys.length === 0) {
    return valuesEqual(stored, op);
  }
  const hasOperatorKey = opKeys.some((k) => k.startsWith('$'));
  if (!hasOperatorKey) {
    throw new Error(`Fake store unsupported nested object filter on ${key}`);
  }
  for (const opKey of opKeys) {
    if (opKey === '$options') {
      if (!('$regex' in op)) {
        throw new Error('Fake store received $options without $regex');
      }
      continue;
    }
    switch (opKey) {
      case '$ne': {
        if (matchesNullOrEqual(stored, op.$ne)) return false;
        break;
      }
      case '$nin': {
        const banned = op.$nin as unknown[];
        if (Array.isArray(stored)) {
          if (
            stored.some((item) =>
              banned.some((b) => matchesNullOrEqual(item, b)),
            )
          ) {
            return false;
          }
        } else if (banned.some((b) => matchesNullOrEqual(stored, b))) {
          return false;
        }
        break;
      }
      case '$in': {
        const allowed = op.$in as unknown[];
        if (Array.isArray(stored)) {
          if (
            !stored.some((item) =>
              allowed.some((a) => matchesNullOrEqual(item, a)),
            )
          ) {
            return false;
          }
        } else if (!allowed.some((a) => matchesNullOrEqual(stored, a))) {
          return false;
        }
        break;
      }
      case '$exists': {
        const has = key in doc && doc[key] !== undefined;
        if (op.$exists ? !has : has) return false;
        break;
      }
      case '$type': {
        if (!matchesType(stored, op.$type)) return false;
        break;
      }
      case '$lt': {
        if (stored === null || stored === undefined) return false;
        if (compareValues(stored, op.$lt) >= 0) return false;
        break;
      }
      case '$lte': {
        if (stored === null || stored === undefined) return false;
        if (compareValues(stored, op.$lte) > 0) return false;
        break;
      }
      case '$gt': {
        if (stored === null || stored === undefined) return false;
        if (compareValues(stored, op.$gt) <= 0) return false;
        break;
      }
      case '$gte': {
        if (stored === null || stored === undefined) return false;
        if (compareValues(stored, op.$gte) < 0) return false;
        break;
      }
      case '$regex': {
        if (typeof stored !== 'string') return false;
        const re = new RegExp(
          String(op.$regex),
          typeof op.$options === 'string' ? op.$options : '',
        );
        if (!re.test(stored)) return false;
        break;
      }
      default:
        throw new Error(`Fake store unsupported field operator: ${opKey}`);
    }
  }
  return true;
}

function matchesFilter(doc: Doc, filter: Doc): boolean {
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') {
      const clauses = value as Doc[];
      if (!clauses.every((clause) => matchesFilter(doc, clause))) return false;
      continue;
    }
    if (key === '$or') {
      const clauses = value as Doc[];
      if (!clauses.some((clause) => matchesFilter(doc, clause))) return false;
      continue;
    }
    if (key.startsWith('$')) {
      throw new Error(`Fake store unsupported filter operator: ${key}`);
    }
    const stored = doc[key];
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      !(value instanceof Types.ObjectId)
    ) {
      if (!matchesFieldOperator(doc, key, value as Doc)) return false;
      continue;
    }
    if (Array.isArray(stored)) {
      if (!stored.some((item) => matchesNullOrEqual(item, value))) return false;
      continue;
    }
    if (!matchesNullOrEqual(stored, value)) return false;
  }
  return true;
}

function applySelect(doc: Doc, select?: string): Doc {
  if (!select || !select.trim()) return { ...doc };
  const tokens = select.trim().split(/\s+/).filter(Boolean);
  const excludes = tokens
    .filter((t) => t.startsWith('-'))
    .map((t) => t.slice(1));
  const includes = tokens.filter((t) => !t.startsWith('-'));
  if (includes.length === 0) {
    const out: Doc = { ...doc };
    for (const field of excludes) {
      delete out[field];
    }
    return out;
  }
  const out: Doc = {};
  if (!excludes.includes('_id') && '_id' in doc) {
    out._id = doc._id;
  }
  for (const field of includes) {
    if (field in doc) out[field] = doc[field];
  }
  return out;
}

function sortDocs(docs: Doc[], sortSpec?: Doc): Doc[] {
  if (!sortSpec) return docs;
  const entries = Object.entries(sortSpec);
  if (entries.length === 0) return docs;
  return [...docs].sort((a, b) => {
    for (const [field, dir] of entries) {
      if (dir !== 1 && dir !== -1) {
        throw new Error(
          `Fake store unsupported sort direction: ${String(dir)}`,
        );
      }
      const cmp = compareValues(a[field], b[field]);
      if (cmp !== 0) return cmp * dir;
    }
    return 0;
  });
}

function assertOnlySetUpdate(update: Doc): Doc {
  const keys = Object.keys(update);
  for (const k of keys) {
    if (k !== '$set') {
      throw new Error(`Fake store unsupported update operator: ${k}`);
    }
  }
  return (update.$set ?? {}) as Doc;
}

function evalAggExpr(doc: Doc, expr: unknown): unknown {
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return doc[expr.slice(1)];
  }
  if (
    expr === null ||
    typeof expr !== 'object' ||
    Array.isArray(expr) ||
    expr instanceof Date ||
    expr instanceof Types.ObjectId
  ) {
    return expr;
  }
  const obj = expr as Doc;
  const keys = Object.keys(obj);
  if (keys.length !== 1) {
    throw new Error(
      `Fake store unsupported aggregate expression: ${keys.join(',')}`,
    );
  }
  const op = keys[0];
  switch (op) {
    case '$eq': {
      const [a, b] = obj.$eq as [unknown, unknown];
      return valuesEqual(evalAggExpr(doc, a), evalAggExpr(doc, b));
    }
    case '$ifNull': {
      const [a, fallback] = obj.$ifNull as [unknown, unknown];
      const v = evalAggExpr(doc, a);
      return v === null || v === undefined ? evalAggExpr(doc, fallback) : v;
    }
    case '$switch': {
      const spec = obj.$switch as {
        branches: Array<{ case: unknown; then: unknown }>;
        default: unknown;
      };
      for (const branch of spec.branches) {
        if (evalAggExpr(doc, branch.case)) {
          return evalAggExpr(doc, branch.then);
        }
      }
      return evalAggExpr(doc, spec.default);
    }
    default:
      throw new Error(`Fake store unsupported aggregate operator: ${op}`);
  }
}

function runAggregatePipeline(docs: Doc[], pipeline: Doc[]): Doc[] {
  let current = docs.map((d) => ({ ...d }));
  for (const stage of pipeline) {
    const keys = Object.keys(stage);
    if (keys.length !== 1) {
      throw new Error(`Fake store invalid pipeline stage: ${keys.join(',')}`);
    }
    const stageName = keys[0];
    switch (stageName) {
      case '$match': {
        current = current.filter((d) => matchesFilter(d, stage.$match as Doc));
        break;
      }
      case '$addFields': {
        const fields = stage.$addFields as Doc;
        current = current.map((d) => {
          const next = { ...d };
          for (const [k, expr] of Object.entries(fields)) {
            next[k] = evalAggExpr(d, expr);
          }
          return next;
        });
        break;
      }
      case '$sort': {
        current = sortDocs(current, stage.$sort as Doc);
        break;
      }
      case '$skip': {
        const skip = stage.$skip as number;
        current = current.slice(Math.max(0, skip));
        break;
      }
      case '$limit': {
        const limit = stage.$limit as number;
        current = current.slice(0, Math.max(0, limit));
        break;
      }
      case '$group': {
        const group = stage.$group as Doc;
        const idExpr = group._id;
        if (typeof idExpr !== 'string' || !idExpr.startsWith('$')) {
          throw new Error(
            `Fake store unsupported $group _id: ${String(idExpr)}`,
          );
        }
        const field = idExpr.slice(1);
        const countSpec = group.count as Doc | undefined;
        if (
          !countSpec ||
          countSpec.$sum !== 1 ||
          Object.keys(group).length !== 2
        ) {
          throw new Error(
            'Fake store only supports $group { _id, count: { $sum: 1 } }',
          );
        }
        const counts = new Map<unknown, number>();
        for (const doc of current) {
          const rawKey = doc[field];
          const key = rawKey === undefined ? null : rawKey;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        current = [...counts.entries()].map(([id, count]) => ({
          _id: id,
          count,
        }));
        break;
      }
      default:
        throw new Error(`Fake store unsupported aggregate stage: ${stageName}`);
    }
  }
  return current;
}

export class FakeOfferCollection {
  constructor(
    private docs: Doc[] = [],
    private fail:
      'read' | 'write' | 'aggregate-sync' | 'count-sync' | null = null,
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
    if (fault === 'offer-count-sync') next.fail = 'count-sync';
    return next;
  }

  countDocuments(filter: Doc): Promise<number> {
    if (this.fail === 'count-sync') {
      throw new Error('offer count sync down');
    }
    return lazyPromise(() => {
      const label =
        filter.partner_availability === 'unavailable'
          ? 'countCatalogOffers:unavailable'
          : 'countCatalogOffers:total';
      this.onCommand?.(label);
      if (this.fail === 'read')
        return Promise.reject(new Error('offer read down'));
      return Promise.resolve(
        this.docs.filter((d) => matchesFilter(d, filter)).length,
      );
    });
  }

  findById(id: Types.ObjectId): { lean: () => Promise<Doc | null> } {
    if (this.fail === 'read') {
      return { lean: () => Promise.reject(new Error('offer read down')) };
    }
    const row = this.docs.find((d) => String(d._id) === String(id)) ?? null;
    return { lean: () => Promise.resolve(row ? { ...row } : null) };
  }

  updateOne(
    filter: Doc,
    update: Doc,
  ): Promise<{ matchedCount: number; n: number; modifiedCount: number }> {
    if (this.fail === 'write')
      return Promise.reject(new Error('offer write down'));
    const $set = assertOnlySetUpdate(update);
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx < 0)
      return Promise.resolve({ matchedCount: 0, n: 0, modifiedCount: 0 });
    const current = this.docs[idx];
    const changed = Object.entries($set).some(
      ([k, v]) => !(k in current) || !valuesEqual(current[k], v),
    );
    this.docs[idx] = { ...current, ...$set };
    return Promise.resolve({
      matchedCount: 1,
      n: 1,
      modifiedCount: changed ? 1 : 0,
    });
  }

  find(filter: Doc): {
    select: (fields?: string) => ReturnType<FakeOfferCollection['find']>;
    lean: () => Promise<Doc[]>;
  } {
    const buildChain = (
      selectSpec?: string,
    ): ReturnType<FakeOfferCollection['find']> => ({
      select: (fields?: string) => buildChain(fields),
      lean: () => {
        if (this.fail === 'read') {
          return Promise.reject(new Error('offer read down'));
        }
        const rows = this.docs
          .filter((d) => matchesFilter(d, filter))
          .map((d) => applySelect(d, selectSpec));
        return Promise.resolve(rows);
      },
    });
    return buildChain();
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
      return Promise.resolve(runAggregatePipeline(this.docs, pipeline));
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
    return { lean: () => Promise.resolve(row ? { ...row } : null) };
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    opts?: { sort?: Doc; returnDocument?: 'before' | 'after' },
  ): Promise<Doc | null> {
    if (this.fail === 'write') throw new Error('run write down');
    if (opts) {
      for (const k of Object.keys(opts)) {
        if (k !== 'sort' && k !== 'returnDocument') {
          throw new Error(
            `Fake store unsupported findOneAndUpdate option: ${k}`,
          );
        }
      }
    }
    const $set = assertOnlySetUpdate(update);
    const candidates = sortDocs(
      this.docs.filter((d) => matchesFilter(d, filter)),
      opts?.sort,
    );
    const target = candidates[0];
    if (!target) return null;
    const before = { ...target };
    Object.assign(target, $set);
    const out = opts?.returnDocument === 'after' ? { ...target } : before;
    return new FakeHydratedRunDoc(out);
  }

  async create(doc: Doc): Promise<Doc> {
    if (this.fail === 'write') throw new Error('run write down');
    if (doc.status === 'queued' || doc.status === 'running') {
      const conflict = this.docs.some(
        (d) =>
          d.kind === doc.kind &&
          (d.status === 'queued' || d.status === 'running'),
      );
      if (conflict) {
        const err = new Error('E11000 duplicate key error collection');
        (err as { code?: number }).code = 11000;
        throw err;
      }
    }
    const row = { _id: new Types.ObjectId(), createdAt: new Date(), ...doc };
    this.docs.push(row);
    return new FakeHydratedRunDoc(row);
  }

  findOne(filter: Doc): {
    sort: (sortSpec?: Doc) => ReturnType<FakeRunCollection['findOne']>;
    select: (fields?: string) => ReturnType<FakeRunCollection['findOne']>;
    lean: () => Promise<Doc | null>;
  } {
    if (this.fail === 'findOne-sync') {
      throw new Error('run findOne sync down');
    }
    const buildChain = (
      sortSpec?: Doc,
      selectSpec?: string,
    ): ReturnType<FakeRunCollection['findOne']> => ({
      sort: (nextSort?: Doc) => buildChain(nextSort, selectSpec),
      select: (fields?: string) => buildChain(sortSpec, fields),
      lean: () =>
        lazyPromise(() => {
          this.onCommand?.('findLastSucceededCatalogProbe');
          if (this.fail === 'read') {
            return Promise.reject(new Error('run read down'));
          }
          const matched = sortDocs(
            this.docs.filter((d) => matchesFilter(d, filter)),
            sortSpec,
          );
          const row = matched[0] ?? null;
          return Promise.resolve(row ? applySelect(row, selectSpec) : null);
        }),
    });
    return buildChain();
  }

  updateOne(filter: Doc, update: Doc): Promise<void> {
    if (this.fail === 'write')
      return Promise.reject(new Error('run write down'));
    const $set = assertOnlySetUpdate(update);
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx >= 0) {
      this.docs[idx] = { ...this.docs[idx], ...$set };
    }
    return Promise.resolve();
  }

  updateMany(filter: Doc, update: Doc): Promise<void> {
    if (this.fail === 'write')
      return Promise.reject(new Error('run write down'));
    const $set = assertOnlySetUpdate(update);
    for (const doc of this.docs) {
      if (matchesFilter(doc, filter)) Object.assign(doc, $set);
    }
    return Promise.resolve();
  }

  snapshot(): Doc[] {
    return this.docs.map((d) => ({ ...d }));
  }
}
