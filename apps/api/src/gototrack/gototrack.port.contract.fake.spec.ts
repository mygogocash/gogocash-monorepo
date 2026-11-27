import { Types } from 'mongoose';

import { MongoGototrackAdapter } from './gototrack.mongo.adapter';
import {
  describeGototrackPortContract,
  type GototrackContractHarness,
  type GototrackStoreFault,
} from './gototrack.port.contract';

type Doc = Record<string, unknown>;

/**
 * What Mongoose's `create` resolves to: a document, not a plain row. Its
 * `toObject()` is the plain row, so an adapter that hands the document
 * itself across the port fails `expectPlainRow` here as on MongoDB.
 */
class MemoryDocument {
  constructor(fields: Doc) {
    Object.assign(this, copyDoc(fields));
  }

  toObject(): Doc {
    return copyDoc(Object.fromEntries(Object.entries(this)));
  }
}

type FailOp =
  | 'find'
  | 'findOne'
  | 'create'
  | 'updateOne'
  | 'findOneAndUpdate'
  | 'deleteOne';

class MemoryModel {
  protected readonly docs: Doc[];
  protected readonly fail: FailOp | null;

  constructor(docs: Doc[], fail: FailOp | null = null) {
    this.docs = docs;
    this.fail = fail;
  }

  find(filter: Doc = {}): {
    sort: (order: Doc) => {
      limit: (count: number) => { lean: () => Promise<Doc[]> };
      lean: () => Promise<Doc[]>;
    };
    lean: () => Promise<Doc[]>;
  } {
    const rows = () =>
      this.docs
        .filter((doc) => matches(doc, filter))
        .map((doc) => copyDoc(doc));
    const read = (sorted: Doc[]) => {
      if (this.fail === 'find')
        return Promise.reject(new Error('gototrack find down'));
      return Promise.resolve(sorted);
    };
    const chain = (sorted: Doc[]) => ({
      limit: (count: number) => ({
        lean: () => read(sorted.slice(0, count)),
      }),
      lean: () => read(sorted),
    });
    return {
      sort: (order: Doc) => {
        const key = Object.keys(order)[0];
        const dir = order[key] as number;
        const sorted = rows().sort((a, b) => {
          const av = a[key];
          const bv = b[key];
          if (av instanceof Date && bv instanceof Date)
            return dir > 0
              ? av.getTime() - bv.getTime()
              : bv.getTime() - av.getTime();
          return String(av).localeCompare(String(bv)) * (dir > 0 ? 1 : -1);
        });
        return chain(sorted);
      },
      lean: () => read(rows()),
    };
  }

  findOne(filter: Doc = {}): {
    lean: () => Promise<Doc | null>;
  } {
    if (this.fail === 'findOne')
      return {
        lean: () => Promise.reject(new Error('gototrack findOne down')),
      };
    const row = this.docs.find((doc) => matches(doc, filter)) ?? null;
    return { lean: () => Promise.resolve(row ? copyDoc(row) : null) };
  }

  create(doc: Doc): Promise<Doc> {
    if (this.fail === 'create')
      return Promise.reject(new Error('gototrack create down'));
    const eventId = doc.detection_event_id;
    if (
      typeof eventId === 'string' &&
      this.docs.some(
        (row) =>
          row.user_id === doc.user_id && row.detection_event_id === eventId,
      )
    ) {
      throw Object.assign(new Error('duplicate activation slot'), {
        code: 11000,
      });
    }
    const stored = copyDoc(doc);
    if (stored._id == null) stored._id = new Types.ObjectId();
    this.docs.push(stored);
    return Promise.resolve(new MemoryDocument(stored) as unknown as Doc);
  }

  findByIdAndUpdate(
    id: Types.ObjectId,
    update: Doc,
    _options: Doc,
  ): { lean: () => Promise<Doc | null> } {
    return {
      lean: () => {
        if (this.fail === 'updateOne')
          return Promise.reject(new Error('gototrack patch down'));
        const index = this.docs.findIndex(
          (doc) => idText(doc._id) === id.toHexString(),
        );
        if (index < 0) return Promise.resolve(null);
        applySet(this.docs[index], update);
        return Promise.resolve(copyDoc(this.docs[index]));
      },
    };
  }

  deleteOne(filter: Doc): Promise<void> {
    if (this.fail === 'deleteOne')
      return Promise.reject(new Error('gototrack delete down'));
    const index = this.docs.findIndex((doc) => matches(doc, filter));
    if (index >= 0) this.docs.splice(index, 1);
    return Promise.resolve();
  }

  findOneAndUpdate(
    filter: Doc,
    update: Doc,
    _options: Doc,
  ): {
    lean: () => Promise<Doc | null>;
  } {
    return {
      lean: () => {
        if (this.fail === 'findOneAndUpdate')
          return Promise.reject(new Error('gototrack settings write down'));
        let row = this.docs.find((doc) => matches(doc, filter));
        if (!row) {
          row = { ...filter };
          if (row._id == null) row._id = new Types.ObjectId();
          this.docs.push(row);
        }
        applySet(row, update);
        return Promise.resolve(copyDoc(row));
      },
    };
  }
}

class OfferMemoryModel {
  constructor(
    private readonly docs: Doc[],
    private readonly fail: FailOp | null = null,
  ) {}

  find(filter: Doc = {}): {
    select: (fields: string) => { lean: () => Promise<Doc[]> };
  } {
    return {
      select: (_fields: string) => ({
        lean: () =>
          this.fail === 'find'
            ? Promise.reject(new Error('gototrack offer find down'))
            : Promise.resolve(
                this.docs
                  .filter((doc) => matches(doc, filter))
                  .map((doc) => copyDoc(doc)),
              ),
      }),
    };
  }
}

function adapter(
  merchants: MemoryModel,
  offers: OfferMemoryModel,
  settings: MemoryModel,
  detections: MemoryModel,
  activations: MemoryModel,
  screenshots: MemoryModel,
): MongoGototrackAdapter {
  return new MongoGototrackAdapter(
    merchants as never,
    detections as never,
    activations as never,
    screenshots as never,
    settings as never,
    offers as never,
  );
}

function brokenHarness(fault: GototrackStoreFault): MongoGototrackAdapter {
  const map: Record<GototrackStoreFault, FailOp> = {
    'merchant-read': 'find',
    'merchant-find-one': 'findOne',
    'offer-read': 'find',
    'settings-read': 'findOne',
    'settings-write': 'findOneAndUpdate',
    'detection-insert': 'create',
    'detection-read': 'find',
    'detection-find-one': 'findOne',
    'activation-read': 'findOne',
    'activation-list': 'find',
    'activation-insert': 'create',
    'activation-patch': 'updateOne',
    'activation-delete': 'deleteOne',
    'screenshot-insert': 'create',
    'screenshot-read': 'findOne',
  };
  const fail = map[fault];
  const merchants = new MemoryModel(
    [],
    fail === 'find' || fail === 'findOne' ? fail : null,
  );
  const offers = new OfferMemoryModel([], fail === 'find' ? fail : null);
  const settings = new MemoryModel(
    [],
    fail === 'findOne' || fail === 'findOneAndUpdate' ? fail : null,
  );
  const detections = new MemoryModel(
    [],
    fail === 'create' || fail === 'find' || fail === 'findOne' ? fail : null,
  );
  const activations = new MemoryModel(
    [],
    fail === 'create' ||
      fail === 'find' ||
      fail === 'findOne' ||
      fail === 'updateOne' ||
      fail === 'deleteOne'
      ? fail
      : null,
  );
  const screenshots = new MemoryModel(
    [],
    fail === 'create' || fail === 'findOne' ? fail : null,
  );
  return adapter(
    merchants,
    offers,
    settings,
    detections,
    activations,
    screenshots,
  );
}

function harness(): GototrackContractHarness {
  const merchants: Doc[] = [];
  const offers: Doc[] = [];
  const settings: Doc[] = [];
  const detections: Doc[] = [];
  const activations: Doc[] = [];
  const screenshots: Doc[] = [];
  const models = () => ({
    merchants: new MemoryModel(merchants),
    offers: new OfferMemoryModel(offers),
    settings: new MemoryModel(settings),
    detections: new MemoryModel(detections),
    activations: new MemoryModel(activations),
    screenshots: new MemoryModel(screenshots),
  });
  return {
    port: () => {
      const m = models();
      return adapter(
        m.merchants,
        m.offers,
        m.settings,
        m.detections,
        m.activations,
        m.screenshots,
      );
    },
    reset: async () => {
      merchants.length = 0;
      offers.length = 0;
      settings.length = 0;
      detections.length = 0;
      activations.length = 0;
      screenshots.length = 0;
    },
    seedMerchant: async (doc) => {
      merchants.push(copyDoc(doc));
    },
    seedOffer: async (doc) => {
      offers.push(copyDoc(doc));
    },
    seedSettings: async (doc) => {
      settings.push(copyDoc(doc));
    },
    merchants: async () => merchants.map((doc) => copyDoc(doc)),
    settings: async () => settings.map((doc) => copyDoc(doc)),
    detections: async () => detections.map((doc) => copyDoc(doc)),
    activations: async () => activations.map((doc) => copyDoc(doc)),
    screenshotJobs: async () => screenshots.map((doc) => copyDoc(doc)),
    broken: (fault) => brokenHarness(fault),
  };
}

describeGototrackPortContract('in-memory stand-in', harness);

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (!same(readPath(doc, key), expected)) return false;
  }
  return true;
}

function same(left: unknown, right: unknown): boolean {
  if (isOperatorDoc(right)) {
    // The adapter sends one operator, `$gt` (the screenshot expiry). Any
    // other operator is refused, so a read never quietly matches nothing.
    return Object.entries(right).every(([operator, bound]) => {
      if (operator !== '$gt')
        throw new Error(`the stand-in has no ${operator} operator`);
      return greaterThan(left, bound);
    });
  }
  if (left instanceof Date && right instanceof Date)
    return left.getTime() === right.getTime();
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  if (
    left !== null &&
    typeof left === 'object' &&
    typeof (left as { toHexString?: unknown }).toHexString === 'function' &&
    typeof right === 'string'
  ) {
    return (left as { toHexString: () => string }).toHexString() === right;
  }
  return left === right;
}

function isOperatorDoc(value: unknown): value is Doc {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    Object.keys(value).some((key) => key.startsWith('$'))
  );
}

/** MongoDB's `$gt` for the kinds the adapter compares: a date or a number. */
function greaterThan(left: unknown, bound: unknown): boolean {
  if (left instanceof Date && bound instanceof Date)
    return left.getTime() > bound.getTime();
  if (typeof left === 'number' && typeof bound === 'number')
    return left > bound;
  return false;
}

function readPath(doc: Doc, path: string): unknown {
  return doc[path];
}

function applySet(doc: Doc, update: Doc): void {
  const set = update.$set as Doc | undefined;
  const fields = set ?? update;
  for (const [key, value] of Object.entries(fields)) {
    if (key.startsWith('$')) continue;
    doc[key] = copyValue(value);
  }
}

function idText(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function copyDoc(doc: Doc): Doc {
  return copyValue(doc) as Doc;
}

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => copyValue(item));
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value === null || typeof value !== 'object') return value;
  const out: Doc = {};
  for (const [key, item] of Object.entries(value as Doc))
    out[key] = copyValue(item);
  return out;
}
