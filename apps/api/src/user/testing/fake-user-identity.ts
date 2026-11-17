import { Types } from 'mongoose';

/**
 * An in-memory `user_identities` stand-in for MongoUserIdentityAdapter.
 *
 * `user_id` is Mixed, so an ObjectId matches only an equal ObjectId and a
 * string matches only an equal string. The active pair is unique the way
 * `uniq_user_identity` is: a second `released: false` row for the same
 * provider and external id throws code 11000. A released row does not.
 */

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  return left === right;
}

function matches(row: Row, filter: Record<string, unknown>): boolean {
  const clauses = Array.isArray(filter.$or)
    ? (filter.$or as Array<Record<string, unknown>>)
    : null;
  if (clauses) return clauses.some((clause) => matches(row, clause));
  return Object.entries(filter).every(([key, expected]) => {
    if (
      expected !== null &&
      typeof expected === 'object' &&
      !(expected instanceof Types.ObjectId) &&
      '$in' in expected
    ) {
      return (expected as { $in: unknown[] }).$in.some((value) =>
        same(row[key], value),
      );
    }
    return same(row[key], expected);
  });
}

function compareSort(
  left: Row,
  right: Row,
  spec: Record<string, number>,
): number {
  for (const [key, direction] of Object.entries(spec)) {
    const a = String(left[key] ?? '');
    const b = String(right[key] ?? '');
    if (a === b) continue;
    return a < b ? -direction : direction;
  }
  return 0;
}

export function createFakeUserIdentity() {
  const rows: Row[] = [];

  function IdentityModel(doc: Record<string, unknown>) {
    return {
      async save() {
        const clash = rows.find(
          (row) =>
            row.provider === doc.provider &&
            row.external_user_id === doc.external_user_id &&
            row.released === false &&
            doc.released === false,
        );
        if (clash) {
          const error = new Error('E11000 duplicate key') as Error & {
            code: number;
          };
          error.code = 11000;
          throw error;
        }
        const stored: Row = {
          _id: new Types.ObjectId(),
          ...doc,
        };
        rows.push(stored);
        return stored;
      },
    };
  }

  const model = Object.assign(IdentityModel, {
    async findOne(filter: Record<string, unknown>) {
      return rows.find((row) => matches(row, filter)) ?? null;
    },
    async updateOne(
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown> },
    ) {
      const row = rows.find((candidate) => matches(candidate, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    find(filter: Record<string, unknown>) {
      return {
        sort(spec: Record<string, number>) {
          return {
            async lean() {
              return rows
                .filter((row) => matches(row, filter))
                .sort((left, right) => compareSort(left, right, spec))
                .map((row) => ({ ...row }));
            },
          };
        },
      };
    },
    async deleteMany(filter: Record<string, unknown>) {
      const before = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (matches(rows[index], filter)) rows.splice(index, 1);
      }
      return { deletedCount: before - rows.length };
    },
  });

  return {
    model,
    get rows() {
      return rows;
    },
    reset() {
      rows.length = 0;
    },
    insert(row: Record<string, unknown>) {
      rows.push({ _id: new Types.ObjectId(), ...row });
    },
  };
}
