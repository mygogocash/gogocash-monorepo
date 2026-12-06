import { createConnection, mongo, type Collection } from 'mongoose';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function refused(): Error {
  return Object.assign(new Error('fixture read refused'), { code: 2 });
}

/**
 * A collection stand-in under the real Mongoose model: the adapter's query is
 * built by Mongoose as on MongoDB, and the rows are read here without any
 * cast. It answers `findOne` with the first stored row the filter matches
 * (an unsorted read takes the first stored), honours an inclusion
 * projection, and refuses any sort (the read it serves has none). A broken
 * stand-in refuses every read with code 2, as the failing view does on
 * MongoDB.
 */
function standIn(collection: Collection, broken: boolean): Row[] {
  const rows: Row[] = [];
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      if (broken) throw refused();
      if (options?.sort && Object.keys(options.sort).length) {
        throw new Error('stand-in serves unsorted reads only');
      }
      const found = rows.find((row) =>
        mongoFilterMatches(row, (filter as Row) ?? {}),
      );
      if (!found) return null;
      return copy(
        options?.projection ? projectFields(found, options.projection)! : found,
      ) as never;
    });
  return rows;
}

/** The referral programme model over an in-memory collection. */
export function fakeQuestReferralProgrammeStore(broken = false) {
  const connection = createConnection();
  const programme = connection.model(
    ReferralProgramme.name,
    ReferralProgrammeSchema,
  );
  const stored = standIn(programme.collection, broken);

  return {
    model: programme,
    close: () => connection.close(),
    async reset() {
      stored.length = 0;
    },
    async seed(rows: Row[]) {
      stored.push(...rows.map(copy));
    },
    async rows() {
      return stored.map(copy);
    },
  };
}
