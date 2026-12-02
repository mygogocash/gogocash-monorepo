import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
type Filter = Record<string, unknown>;

/**
 * #6399 Part 5 (fix round 1): an in-memory stand-in for the `ReauthProof`
 * model, so the shipped `MongoReauthProofAdapter` runs the shared contract in
 * CI. It answers only the two calls the adapter sends and reads every filter
 * with `mongoFilterMatches`, so a dropped or widened predicate changes what
 * the spend finds, as on MongoDB (it never casts: a member id matches only an
 * equal ObjectId and a bound only a stored `Date`). It handles `$set` only and
 * no option but `returnDocument`: any other update operator or option throws,
 * as `mongoFilterMatches` does for a filter operator, instead of being dropped.
 *
 * The proof hash is unique, as the store's index makes it, and a repeat is
 * refused with MongoDB's duplicate-key error. The spend finishes its write
 * before it yields, as one MongoDB write is atomic for its row, and answers
 * the document after it.
 */
export class FakeReauthProofModel {
  /** Set to make every call fail, as a store that refuses it. */
  fail: Error | null = null;

  constructor(readonly rows: Row[] = []) {}

  async create(doc: Filter) {
    if (this.fail) throw this.fail;
    if (this.rows.some((row) => row.proof_hash === doc.proof_hash)) {
      throw Object.assign(new Error('E11000 duplicate key error'), {
        name: 'MongoServerError',
        code: 11000,
      });
    }
    this.rows.push({ _id: new Types.ObjectId(), ...doc });
  }

  findOneAndUpdate(
    filter: Filter,
    update: { $set: Filter },
    options: { returnDocument?: 'before' | 'after' } = {},
  ) {
    return {
      exec: async () => {
        if (this.fail) throw this.fail;
        const operator = Object.keys(update).find((key) => key !== '$set');
        if (operator) {
          throw new Error(
            `FakeReauthProofModel does not handle the operator ${operator}`,
          );
        }
        const option = Object.keys(options).find(
          (key) => key !== 'returnDocument',
        );
        if (option) {
          throw new Error(
            `FakeReauthProofModel does not handle the option ${option}`,
          );
        }
        const row = this.rows.find((stored) =>
          mongoFilterMatches(stored, filter),
        );
        if (!row) return null;
        const before = { ...row };
        Object.assign(row, update.$set);
        const answered =
          options.returnDocument === 'after' ? { ...row } : before;
        return { toObject: () => answered };
      },
    };
  }
}
