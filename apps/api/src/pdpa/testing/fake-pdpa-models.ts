import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the consent and export collections (#6399 Part 3).
 * An ObjectId matches only an equal ObjectId, a string only an equal string,
 * and a Date only an equal Date. `purposes.purposeCode` matches an element
 * of the purposes array. The real adapters run on these in CI.
 */

type Doc = Record<string, unknown>;

function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Record<string, unknown>[]).some((branch) =>
        matches(doc, branch),
      );
    }
    if (key === 'purposes.purposeCode') {
      const codes = (
        (doc.purposes as Array<{ purposeCode?: string }> | undefined) ?? []
      ).map((purpose) => purpose.purposeCode);
      return codes.some((code) =>
        mongoFilterMatches({ value: code }, { value: condition }),
      );
    }
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

function compare(left: Doc, right: Doc, spec: Record<string, number>): number {
  for (const [key, direction] of Object.entries(spec)) {
    const a = left[key];
    const b = right[key];
    let order = 0;
    if (a instanceof Date && b instanceof Date)
      order = a.getTime() - b.getTime();
    else if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
      const ah = a.toHexString();
      const bh = b.toHexString();
      order = ah < bh ? -1 : ah > bh ? 1 : 0;
    } else {
      const as = String(a);
      const bs = String(b);
      order = as < bs ? -1 : as > bs ? 1 : 0;
    }
    if (order !== 0) return order * direction;
  }
  return 0;
}

function omitUndefined(doc: Doc): Doc {
  const out: Doc = {};
  for (const [key, value] of Object.entries(doc)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

class Query {
  private sortSpec: Record<string, number> | null = null;
  private cap = Number.POSITIVE_INFINITY;

  constructor(
    private readonly rows: () => Doc[],
    private readonly filter: Doc,
    private readonly one: boolean,
  ) {}

  sort(spec: Record<string, number>): this {
    this.sortSpec = spec;
    return this;
  }

  limit(value: number): this {
    this.cap = value;
    return this;
  }

  lean(): this {
    return this;
  }

  exec(): Promise<Doc | Doc[] | null> {
    let matched = this.rows().filter((row) => matches(row, this.filter));
    if (this.sortSpec) {
      const spec = this.sortSpec;
      matched = [...matched].sort((a, b) => compare(a, b, spec));
    }
    matched = matched.slice(0, this.cap).map((row) => ({ ...row }));
    if (this.one) return Promise.resolve(matched[0] ?? null);
    return Promise.resolve(matched);
  }

  then<T>(
    onFulfilled: (value: Doc | Doc[] | null) => T,
    onRejected?: (error: unknown) => T,
  ): Promise<T> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

export class FakePdpaConsentModel {
  docs: Doc[] = [];

  async create(doc: Doc): Promise<Doc> {
    const stored = omitUndefined({
      ...doc,
      _id: new Types.ObjectId(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    this.docs.push(stored);
    return stored;
  }

  findOne(filter: Doc): Query {
    return new Query(() => this.docs, filter, true);
  }

  find(filter: Doc): Query {
    return new Query(() => this.docs, filter, false);
  }

  async findOneAndUpdate(
    filter: Doc,
    update: { $setOnInsert?: Doc },
    options?: { upsert?: boolean },
  ): Promise<Doc | null> {
    const found = this.docs.find((row) => matches(row, filter));
    if (found) return found;
    if (!options?.upsert) return null;
    const insert = omitUndefined({ ...(update.$setOnInsert ?? {}) });
    const id = insert._id;
    if (
      id instanceof Types.ObjectId &&
      this.docs.some(
        (row) => row._id instanceof Types.ObjectId && row._id.equals(id),
      )
    ) {
      throw Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
      });
    }
    const stored = {
      ...insert,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.docs.push(stored);
    return stored;
  }

  async deleteMany(filter: Doc): Promise<{ deletedCount: number }> {
    const before = this.docs.length;
    this.docs = this.docs.filter((row) => !matches(row, filter));
    return { deletedCount: before - this.docs.length };
  }
}

export class FakePdpaRequestModel {
  docs: Doc[] = [];

  async create(doc: Doc): Promise<Doc> {
    const stored = omitUndefined({
      ...doc,
      _id: new Types.ObjectId(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    this.docs.push(stored);
    return stored;
  }

  findOne(filter: Doc): Query {
    return new Query(() => this.docs, filter, true);
  }
}

export class FakePdpaClaimModel {
  docs: Doc[] = [];

  async updateOne(
    filter: Doc,
    update: { $set: Doc },
    options?: { upsert?: boolean },
  ): Promise<{ matchedCount: number; upsertedCount: number }> {
    const id = filter._id;
    const existing = this.docs.find(
      (row) =>
        row._id instanceof Types.ObjectId &&
        id instanceof Types.ObjectId &&
        row._id.equals(id),
    );
    if (existing && matches(existing, filter)) {
      Object.assign(existing, update.$set);
      return { matchedCount: 1, upsertedCount: 0 };
    }
    if (!options?.upsert) return { matchedCount: 0, upsertedCount: 0 };
    if (existing) {
      throw Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
      });
    }
    this.docs.push(omitUndefined({ _id: id, ...update.$set }));
    return { matchedCount: 0, upsertedCount: 1 };
  }

  async deleteOne(filter: Doc): Promise<{ deletedCount: number }> {
    const index = this.docs.findIndex((row) => matches(row, filter));
    if (index < 0) return { deletedCount: 0 };
    this.docs.splice(index, 1);
    return { deletedCount: 1 };
  }
}

export function brokenPdpaModel(): {
  create: () => Promise<never>;
  findOne: () => Query;
  find: () => Query;
  findOneAndUpdate: () => Promise<never>;
  deleteMany: () => Promise<never>;
  updateOne: () => Promise<never>;
  deleteOne: () => Promise<never>;
} {
  const fail = () => Promise.reject(new Error('store down'));
  const down = () => {
    const query = new Query(() => [], {}, false);
    query.exec = fail;
    return query;
  };
  return {
    create: fail,
    findOne: down,
    find: down,
    findOneAndUpdate: fail,
    deleteMany: fail,
    updateOne: fail,
    deleteOne: fail,
  };
}
