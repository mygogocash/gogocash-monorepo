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
    new Error('E11000 duplicate key error (in-memory user-contact-otp store)'),
    { code: 11000 },
  );
}

function applyUpdate(doc: Row, update: Row): void {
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
  const addToSet = update.$addToSet as
    Record<string, { $each?: unknown[] } | unknown> | undefined;
  if (addToSet) {
    for (const [k, spec] of Object.entries(addToSet)) {
      const existing = Array.isArray(doc[k]) ? [...(doc[k] as unknown[])] : [];
      const items =
        spec && typeof spec === 'object' && '$each' in spec
          ? ((spec as { $each?: unknown[] }).$each ?? [])
          : [spec];
      for (const item of items) {
        if (!existing.some((cur) => cur === item)) existing.push(item);
      }
      doc[k] = existing;
    }
  }
}

export function fakeUserContactOtpStore(broken = false) {
  let users: Row[] = [];
  let otps: Row[] = [];
  let identities: Row[] = [];

  function checkEmailUnique(candidate: Row, excludeIdx = -1): void {
    if (!Object.prototype.hasOwnProperty.call(candidate, 'email')) return;
    const email = candidate.email;
    const dup = users.some(
      (u, idx) =>
        idx !== excludeIdx &&
        Object.prototype.hasOwnProperty.call(u, 'email') &&
        u.email === email,
    );
    if (dup) throw duplicateKey();
  }

  function wrapOtpDoc(row: Row) {
    const doc: Row = {
      ...copy(row),
      save: async () => {
        if (broken) throw writeRefused();
        const idx = otps.findIndex(
          (r) =>
            r._id instanceof Types.ObjectId &&
            doc._id instanceof Types.ObjectId &&
            r._id.equals(doc._id),
        );
        if (idx === -1) throw new Error('DocumentNotFoundError');
        const { save: _s, ...plain } = doc;
        otps[idx] = copy(plain);
      },
    };
    return doc;
  }

  const userModel = {
    findById(id: unknown) {
      return {
        async exec() {
          if (broken) throw readRefused();
          const hit = users.find((u) => mongoFilterMatches(u, { _id: id }));
          return hit ? copy(hit) : null;
        },
      };
    },
    findOne(filter: Row) {
      let projection: Row | undefined;
      let isLean = false;
      const query = {
        select(sel: Row) {
          projection = sel;
          return query;
        },
        lean() {
          isLean = true;
          return query;
        },
        async exec() {
          if (broken) throw readRefused();
          const hit = users.find((u) => mongoFilterMatches(u, filter)) ?? null;
          if (!hit) return null;
          const out = projection
            ? projectFields(copy(hit), projection)
            : copy(hit);
          return isLean ? out : out;
        },
      };
      return query;
    },
    findOneAndUpdate(
      filter: Row,
      update: Row,
      options?: { returnDocument?: string },
    ) {
      return {
        async exec() {
          if (broken) throw writeRefused();
          const idx = users.findIndex((u) => mongoFilterMatches(u, filter));
          if (idx === -1) return null;
          const before = copy(users[idx]);
          const next = copy(users[idx]);
          applyUpdate(next, update);
          checkEmailUnique(next, idx);
          users[idx] = next;
          return options?.returnDocument === 'after' ? copy(next) : before;
        },
      };
    },
  };

  const otpModel = {
    findOneAndUpdate(
      filter: Row,
      update: Row,
      options?: { upsert?: boolean; returnDocument?: string },
    ) {
      return {
        async exec() {
          if (broken) throw writeRefused();
          const idx = otps.findIndex((o) => mongoFilterMatches(o, filter));
          if (idx === -1) {
            if (!options?.upsert) return null;
            const created: Row = {
              _id: new Types.ObjectId(),
              ...copy(filter),
              attempts: 0,
              verified: false,
            };
            applyUpdate(created, update);
            otps.push(created);
            return options?.returnDocument === 'after' ? copy(created) : null;
          }
          const before = copy(otps[idx]);
          const next = copy(otps[idx]);
          applyUpdate(next, update);
          otps[idx] = next;
          return options?.returnDocument === 'after' ? copy(next) : before;
        },
      };
    },
    findOne(filter: Row) {
      return {
        async exec() {
          if (broken) throw readRefused();
          const hit = otps.find((o) => mongoFilterMatches(o, filter));
          return hit ? wrapOtpDoc(hit) : null;
        },
      };
    },
    deleteOne(filter: Row) {
      return {
        async exec() {
          if (broken) throw writeRefused();
          const idx = otps.findIndex((o) => mongoFilterMatches(o, filter));
          if (idx === -1) return { deletedCount: 0 };
          otps.splice(idx, 1);
          return { deletedCount: 1 };
        },
      };
    },
  };

  const identityModel = {
    find(filter: Row) {
      let projection: Row | undefined;
      const query = {
        select(sel: string) {
          projection = { [sel]: 1 };
          return query;
        },
        lean() {
          return query;
        },
        async exec() {
          if (broken) throw readRefused();
          const hits = identities.filter((r) => mongoFilterMatches(r, filter));
          return hits.map((r) =>
            projection ? projectFields(copy(r), projection)! : copy(r),
          );
        },
      };
      return query;
    },
  };

  return {
    models: { otpModel, userModel, identityModel },
    async reset() {
      users = [];
      otps = [];
      identities = [];
    },
    async seed(data: { users?: Row[]; otps?: Row[]; identities?: Row[] }) {
      for (const u of data.users ?? []) {
        const row = copy(u);
        checkEmailUnique(row);
        users.push(row);
      }
      for (const o of data.otps ?? []) otps.push(copy(o));
      for (const i of data.identities ?? []) identities.push(copy(i));
    },
    async storedUsers() {
      return users.map((u) => copy(u));
    },
    async storedOtps() {
      return otps.map((o) => copy(o));
    },
  };
}
