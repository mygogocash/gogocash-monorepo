import { Types } from 'mongoose';

/**
 * An in-memory stand-in for `member_sign_in_events` (#6399 Part 1).
 *
 * It compares values the way MongoDB does: an ObjectId matches only an equal
 * ObjectId, a string only an equal string, and a Date only an equal Date.
 * The real adapter runs on it in CI, where the replica-set contract is skipped.
 */

type Doc = Record<string, unknown>;

function sameValue(value: unknown, expected: unknown): boolean {
  if (expected instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(expected);
  }
  if (expected instanceof Date) {
    return value instanceof Date && value.getTime() === expected.getTime();
  }
  return value === expected;
}

function matchesValue(value: unknown, cond: unknown): boolean {
  if (
    cond === null ||
    typeof cond !== 'object' ||
    cond instanceof Types.ObjectId ||
    cond instanceof Date
  ) {
    return sameValue(value, cond);
  }
  const ops = cond as Doc;
  return Object.entries(ops).every(([op, arg]) => {
    switch (op) {
      case '$gte':
        return value instanceof Date && value >= (arg as Date);
      case '$lt':
        return value instanceof Date && value < (arg as Date);
      case '$regex':
        return (
          typeof value === 'string' &&
          new RegExp(arg as string, (ops.$options as string) ?? '').test(value)
        );
      case '$options':
        return true;
      default:
        throw new Error(`operator not allowed: ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return matchesValue(doc[key], cond);
  });
}

function sortToken(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

export class FakeMemberSignInModel {
  docs: Doc[] = [];

  constructor(private readonly retentionIndex = true) {}

  async create(doc: Doc): Promise<Doc> {
    const stored = { _id: new Types.ObjectId(), ...doc };
    this.docs.push(stored);
    return stored;
  }

  find(filter: Doc) {
    let fields: string[] | null = null;
    let sort: [string, number][] = [];
    let skip = 0;
    let limit = Number.POSITIVE_INFINITY;
    const query = {
      select: (value: string) => {
        fields = value.split(/\s+/).filter((field) => field.length > 0);
        return query;
      },
      sort: (value: Record<string, 1 | -1>) => {
        sort = Object.entries(value);
        return query;
      },
      skip: (value: number) => {
        skip = value;
        return query;
      },
      limit: (value: number) => {
        limit = value;
        return query;
      },
      lean: () => query,
      exec: async () =>
        this.docs
          .filter((doc) => matches(doc, filter))
          .sort((a, b) => {
            for (const [key, dir] of sort) {
              const av = sortToken(a[key]);
              const bv = sortToken(b[key]);
              if (av < bv) return -dir;
              if (av > bv) return dir;
            }
            return 0;
          })
          .slice(skip, skip + limit)
          .map((doc) =>
            Object.fromEntries(
              Object.entries(doc).filter(
                ([key]) =>
                  fields === null || key === '_id' || fields.includes(key),
              ),
            ),
          ),
    };
    return query;
  }

  countDocuments(filter: Doc) {
    return {
      exec: async () => this.docs.filter((doc) => matches(doc, filter)).length,
    };
  }

  async deleteMany(filter: Doc): Promise<{ deletedCount: number }> {
    const before = this.docs.length;
    this.docs = this.docs.filter((doc) => !matches(doc, filter));
    return { deletedCount: before - this.docs.length };
  }

  async init(): Promise<void> {
    return undefined;
  }

  async listIndexes(): Promise<Array<{ name: string }>> {
    const indexes = [{ name: '_id_' }, { name: 'member_sign_in_user_at' }];
    if (this.retentionIndex) {
      indexes.push({ name: 'ttl_member_sign_in_event' });
    }
    return indexes;
  }
}
