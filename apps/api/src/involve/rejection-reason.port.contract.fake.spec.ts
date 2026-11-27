import { describeRejectionReasonPortContract } from './rejection-reason.port.contract';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';

type Doc = Record<string, unknown>;

function leanExec<T>(value: T) {
  return { lean: () => ({ exec: () => Promise.resolve(value) }) };
}

describe('MongoRejectionReasonAdapter contract on stand-ins (#6398 Part 3)', () => {
  let unmappedDocs: Doc[];
  let mapDocs: Doc[];
  let fail: boolean;

  const unmappedModel = {
    updateOne: jest.fn(async (filter: Doc, update: Doc, options?: Doc) => {
      if (fail) throw new Error('down');
      const key = String(filter.note_key);
      let row = unmappedDocs.find((doc) => doc.note_key === key);
      if (!row && options?.upsert) {
        row = { note_key: key };
        unmappedDocs.push(row);
        for (const [op, value] of Object.entries(
          (update.$setOnInsert ?? {}) as Doc,
        )) {
          (row as Doc)[op] = value;
        }
      }
      if (!row) return { acknowledged: true };
      for (const [field, value] of Object.entries((update.$set ?? {}) as Doc)) {
        row[field] = value;
      }
      if (update.$inc) {
        const inc = update.$inc as Doc;
        row.sightings =
          Number((row as Doc).sightings ?? 0) + Number(inc.sightings);
      }
      if (update.$push) {
        const ids = ((row as Doc).example_conversion_ids as number[]) ?? [];
        const push = update.$push as Doc;
        const next = (push.example_conversion_ids as Doc).$each as number[];
        (row as Doc).example_conversion_ids = [...ids, ...next].slice(-5);
      }
      return { acknowledged: true };
    }),
    find: jest.fn((filter: Doc) => ({
      sort: () => ({
        limit: () =>
          leanExec(
            unmappedDocs
              .filter((doc) =>
                filter.open === undefined ? true : doc.open === filter.open,
              )
              .sort(
                (a, b) =>
                  new Date(String(b.last_seen_at)).getTime() -
                  new Date(String(a.last_seen_at)).getTime(),
              ),
          ),
      }),
    })),
    updateMany: jest.fn(async (filter: Doc, update: Doc) => {
      if (fail) throw new Error('down');
      for (const row of unmappedDocs.filter(
        (doc) => doc.note_key === filter.note_key,
      )) {
        Object.assign(row, (update.$set ?? {}) as Doc);
      }
      return { acknowledged: true };
    }),
  };

  const mapModel = {
    find: jest.fn((_filter: Doc, projection?: Doc) => {
      if (fail) throw new Error('down');
      const rows = mapDocs.map((row) => {
        if (!projection) return { ...row, _id: 0 };
        const out: Doc = {};
        if (projection.note_key) out.note_key = row.note_key;
        if (projection.type) out.type = row.type;
        if (projection._id === 0) return out;
        return { ...out, _id: 0 };
      });
      return leanExec(rows);
    }),
    findOneAndUpdate: jest.fn((filter: Doc, update: Doc) => {
      const previous = mapDocs.find((row) => row.note_key === filter.note_key);
      const row: Doc = previous ?? { note_key: filter.note_key };
      if (!previous) mapDocs.push(row);
      Object.assign(row, (update.$set ?? {}) as Doc);
      return leanExec(previous ?? null);
    }),
  };

  describeRejectionReasonPortContract('fake store', () => ({
    port: () =>
      new MongoRejectionReasonAdapter(
        unmappedModel as never,
        mapModel as never,
      ),
    reset: async () => {
      unmappedDocs = [];
      mapDocs = [];
      fail = false;
      jest.clearAllMocks();
    },
    seedUnmapped: async (rows) => {
      unmappedDocs.push(...rows.map((row) => ({ ...row })));
    },
    seedMaps: async (rows) => {
      mapDocs.push(...rows.map((row) => ({ ...row })));
    },
    unmapped: async () => unmappedDocs.map((row) => ({ ...row })),
    maps: async () => mapDocs.map((row) => ({ ...row })),
    brokenPort: () => {
      fail = true;
      return new MongoRejectionReasonAdapter(
        unmappedModel as never,
        mapModel as never,
      );
    },
  }));
});
