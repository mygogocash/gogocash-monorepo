import { mongo, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

type Row = Record<string, unknown>;

function copy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function readRefused(): Error {
  return Object.assign(new Error('fixture read refused'), { code: 2 });
}

function writeRefused(): Error {
  return Object.assign(new Error('Namespace is a view, not a collection'), {
    code: 166,
    codeName: 'CommandNotSupportedOnView',
  });
}

function duplicateKey(): Error {
  return Object.assign(
    new Error('E11000 duplicate key error (in-memory member erasure store)'),
    { code: 11000 },
  );
}

function selectToProjection(selectSpec: unknown): Record<string, 1> {
  if (typeof selectSpec === 'string') {
    const entries = selectSpec
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((field) => [field, 1 as const]);
    return Object.fromEntries(entries);
  }
  if (selectSpec && typeof selectSpec === 'object') {
    return selectSpec as Record<string, 1>;
  }
  throw new Error('unsupported projection in fake-admin-member-erasure-store');
}

function applyUserUpdate(doc: Row, update: Row): void {
  const keys = Object.keys(update);
  if (keys.some((k) => k.startsWith('$'))) {
    const set = update.$set as Row | undefined;
    if (set) {
      for (const [k, v] of Object.entries(set)) {
        doc[k] = copy({ v }).v;
      }
    }
    const unset = update.$unset as Row | undefined;
    if (unset) {
      for (const k of Object.keys(unset)) {
        delete doc[k];
      }
    }
  } else {
    for (const [k, v] of Object.entries(update)) {
      doc[k] = copy({ v }).v;
    }
  }
}

export function fakeAdminMemberErasureStore(broken = false) {
  let committed: Row[] = [];
  let staged: Row[] | null = null;
  let activeSession: object | null = null;

  function rowsFor(session?: object | null): Row[] {
    if (session && session === activeSession && staged) return staged;
    return committed;
  }

  function checkUnique(rows: Row[], candidate: Row, skipIdx = -1): void {
    const candidateId = candidate._id as Types.ObjectId | undefined;
    const candidateFirebase = candidate.id_firebase ?? null;
    for (let i = 0; i < rows.length; i += 1) {
      if (i === skipIdx) continue;
      const existing = rows[i];
      if (
        candidateId instanceof Types.ObjectId &&
        existing._id instanceof Types.ObjectId &&
        candidateId.equals(existing._id)
      ) {
        throw duplicateKey();
      }
      if ((existing.id_firebase ?? null) === candidateFirebase) {
        throw duplicateKey();
      }
    }
  }

  const userModel = {
    findById(id: unknown) {
      let projection: Record<string, 1> | undefined;
      const query = {
        select(sel: unknown) {
          projection = selectToProjection(sel);
          return query;
        },
        lean() {
          return query;
        },
        async exec() {
          if (broken) throw readRefused();
          const hit = committed.find((r) => mongoFilterMatches(r, { _id: id }));
          if (!hit) return null;
          return projection ? projectFields(copy(hit), projection) : copy(hit);
        },
      };
      return query;
    },
    find(filter: Row, projection?: Record<string, 1>) {
      return {
        async exec() {
          if (broken) throw readRefused();
          const hits = committed.filter((r) => mongoFilterMatches(r, filter));
          return hits.map((r) =>
            projection ? projectFields(copy(r), projection)! : copy(r),
          );
        },
      };
    },
    async findOneAndUpdate(
      filter: Row,
      update: Row,
      options?: { returnDocument?: string; session?: object },
    ) {
      if (broken) throw writeRefused();
      const target = rowsFor(options?.session);
      const idx = target.findIndex((r) => mongoFilterMatches(r, filter));
      if (idx === -1) return null;
      const before = copy(target[idx]);
      const next = copy(target[idx]);
      applyUserUpdate(next, update);
      checkUnique(target, next, idx);
      target[idx] = next;
      return options?.returnDocument === 'after' ? copy(next) : before;
    },
    async updateMany(filter: Row, update: Row, options?: { session?: object }) {
      if (broken) throw writeRefused();
      const target = rowsFor(options?.session);
      let matchedCount = 0;
      for (let i = 0; i < target.length; i += 1) {
        if (!mongoFilterMatches(target[i], filter)) continue;
        matchedCount += 1;
        const next = copy(target[i]);
        applyUserUpdate(next, update);
        checkUnique(target, next, i);
        target[i] = next;
      }
      return { matchedCount, modifiedCount: matchedCount };
    },
  };

  const connection = {
    async startSession() {
      const session = {
        async withTransaction(fn: () => Promise<void>) {
          activeSession = session;
          staged = committed.map((r) => copy(r));
          try {
            await fn();
            committed = staged;
          } finally {
            staged = null;
            activeSession = null;
          }
        },
        async endSession() {
          staged = null;
          activeSession = null;
        },
      };
      return session;
    },
  };

  return {
    models: { userModel },
    connection,
    async reset() {
      committed = [];
      staged = null;
      activeSession = null;
    },
    async seed(rows: Row[]) {
      for (const row of rows) {
        const cloned = copy(row);
        checkUnique(committed, cloned);
        committed.push(cloned);
      }
    },
    async stored() {
      return committed.map((r) => copy(r));
    },
  };
}
