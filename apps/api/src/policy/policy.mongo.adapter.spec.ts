import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { mongo, Types, type ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';

import { MongoPolicyAdapter } from './policy.mongo.adapter';
import { PolicyPort, type PolicyContentRecord } from './policy.port';
import { Policy } from './schemas/policy.schema';

/**
 * #6462 Part 11. `MongoPolicyAdapter` sends the calls `PolicyService` sent
 * before the move, call for call: each model call, its arguments (with the
 * key order of every filter, update and options object), and its chain
 * (`.session()`, `.sort()`, `.lean()`), with and without a token. Nest
 * builds the adapter with a recording stand-in per model token, each naming
 * its own model, so a crossed `@InjectModel` sends a call to another model
 * and fails here. The token is a real one, over a driver session that has a
 * transaction open and never reaches a server.
 */

type Recorded = {
  model: string;
  method: string;
  args: unknown[];
  chain: unknown[][];
};

class RecordedQuery implements PromiseLike<unknown> {
  constructor(
    private readonly call: Recorded,
    private readonly answer: () => Promise<unknown>,
  ) {}

  session(session: unknown): this {
    this.call.chain.push(['session', session]);
    return this;
  }

  sort(spec: unknown): this {
    this.call.chain.push(['sort', spec]);
    return this;
  }

  lean(): this {
    this.call.chain.push(['lean']);
    return this;
  }

  then<A = unknown, B = never>(
    onfulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.answer().then(onfulfilled, onrejected);
  }
}

/** A model stand-in: records each call and answers `answers[method]`. */
function recordingModel(
  model: string,
  calls: Recorded[],
  answers: Record<string, unknown>,
) {
  const method =
    (name: string) =>
    (...args: unknown[]) => {
      const call: Recorded = { model, method: name, args, chain: [] };
      calls.push(call);
      return new RecordedQuery(call, async () => {
        const answer = answers[name];
        if (answer instanceof Error) throw answer;
        return answer;
      });
    };
  return {
    exists: method('exists'),
    findOne: method('findOne'),
    find: method('find'),
    findOneAndUpdate: method('findOneAndUpdate'),
    deleteOne: method('deleteOne'),
  };
}

const CATEGORY_HEX = '646211000000000000000a01';
const CATEGORY_ID = new Types.ObjectId(CATEGORY_HEX);
const ACTIVE_FILTER_OR = [
  { lifecycle_status: 'active' },
  { lifecycle_status: { $exists: false } },
];
const BANNER: PolicyContentRecord = {
  primary_locale: 'en',
  translations: { en: 'Banner' },
};
const TERMS: PolicyContentRecord = {
  primary_locale: 'th',
  translations: { th: 'Terms' },
};

const client = new mongo.MongoClient('mongodb://127.0.0.1:9', {
  serverSelectionTimeoutMS: 50,
});
let session: ClientSession;
let token: TransactionToken;

async function wired(answers: Record<string, unknown> = {}) {
  const calls: Recorded[] = [];
  const moduleRef = await Test.createTestingModule({
    providers: [
      MongoPolicyAdapter,
      { provide: PolicyPort, useExisting: MongoPolicyAdapter },
      {
        provide: getModelToken(Policy.name),
        useValue: recordingModel('Policy', calls, answers),
      },
      {
        provide: getModelToken(Category.name),
        useValue: recordingModel('Category', calls, answers),
      },
    ],
  }).compile();
  return { port: moduleRef.get(PolicyPort), calls, moduleRef };
}

describe('MongoPolicyAdapter, call for call (#6462 Part 11)', () => {
  beforeEach(() => {
    session = client.startSession();
    session.startTransaction();
    token = mongoTokenFor(session);
  });

  afterEach(async () => {
    await session.endSession();
  });

  afterAll(async () => {
    await client.close();
  });

  it('is the port: the provider hands out the adapter itself', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(PolicyPort)).toBe(moduleRef.get(MongoPolicyAdapter));
  });

  describe('activeCategoryExists', () => {
    it('sends categories.exists({ _id, $or }).lean() with no session for null, and answers whether a row came back', async () => {
      const { port, calls } = await wired({ exists: { _id: CATEGORY_ID } });
      await expect(port.activeCategoryExists(CATEGORY_HEX, null)).resolves.toBe(
        true,
      );
      expect(calls).toEqual([
        {
          model: 'Category',
          method: 'exists',
          args: [{ _id: CATEGORY_ID, $or: ACTIVE_FILTER_OR }],
          chain: [['lean']],
        },
      ]);
      expect(Object.keys(calls[0].args[0] as object)).toEqual(['_id', '$or']);

      const none = await wired({ exists: null });
      await expect(
        none.port.activeCategoryExists(CATEGORY_HEX, null),
      ).resolves.toBe(false);
    });

    it("chains the run's session before .lean() with a token", async () => {
      const { port, calls } = await wired({ exists: { _id: CATEGORY_ID } });
      await port.activeCategoryExists(CATEGORY_HEX, token);
      expect(calls[0].chain).toEqual([['session', session], ['lean']]);
      expect(calls[0].chain[0][1]).toBe(session);
    });

    it('turns no invalid id into a call', async () => {
      const { port, calls } = await wired();
      await expect(port.activeCategoryExists('nope', null)).rejects.toThrow();
      expect(calls).toEqual([]);
    });
  });

  describe('categoryPolicy', () => {
    it('sends policies.findOne({ category_id }).lean() and answers a plain row, ids as text', async () => {
      const policyId = new Types.ObjectId();
      const { port, calls } = await wired({
        findOne: { _id: policyId, category_id: CATEGORY_ID, terms: TERMS },
      });
      await expect(port.categoryPolicy(CATEGORY_HEX)).resolves.toEqual({
        _id: policyId.toHexString(),
        category_id: CATEGORY_HEX,
        terms: TERMS,
      });
      expect(calls).toEqual([
        {
          model: 'Policy',
          method: 'findOne',
          args: [{ category_id: CATEGORY_ID }],
          chain: [['lean']],
        },
      ]);

      const none = await wired({ findOne: null });
      await expect(none.port.categoryPolicy(CATEGORY_HEX)).resolves.toBeNull();
    });
  });

  describe('activeCategoryPolicies', () => {
    it('sends categories.find($or, { _id: 1 }).lean(), then policies.find({ category_id: { $in } }).sort({ updatedAt: -1 }).lean() with the ids it read', async () => {
      const ids = [CATEGORY_ID, new Types.ObjectId()];
      const { port, calls } = await wired({
        find: [{ _id: ids[0] }, { _id: ids[1] }],
      });
      // The stand-in answers both finds alike; the second answer is the rows.
      const rows = await port.activeCategoryPolicies();

      expect(calls).toEqual([
        {
          model: 'Category',
          method: 'find',
          args: [{ $or: ACTIVE_FILTER_OR }, { _id: 1 }],
          chain: [['lean']],
        },
        {
          model: 'Policy',
          method: 'find',
          args: [{ category_id: { $in: ids } }],
          chain: [['sort', { updatedAt: -1 }], ['lean']],
        },
      ]);
      const $in = (calls[1].args[0] as { category_id: { $in: unknown[] } })
        .category_id.$in;
      expect($in[0]).toBe(ids[0]);
      expect(rows).toEqual([
        { _id: ids[0].toHexString() },
        { _id: ids[1].toHexString() },
      ]);
    });

    it('sends only the category read when no category is active, and answers []', async () => {
      const { port, calls } = await wired({ find: [] });
      await expect(port.activeCategoryPolicies()).resolves.toEqual([]);
      expect(calls.map((call) => `${call.model}.${call.method}`)).toEqual([
        'Category.find',
      ]);
    });
  });

  describe('policyExists', () => {
    it('sends policies.exists({ category_id }) with no chain for null, and the session alone with a token', async () => {
      const { port, calls } = await wired({ exists: { _id: 1 } });
      await expect(port.policyExists(CATEGORY_HEX, null)).resolves.toBe(true);
      await expect(port.policyExists(CATEGORY_HEX, token)).resolves.toBe(true);
      expect(calls).toEqual([
        {
          model: 'Policy',
          method: 'exists',
          args: [{ category_id: CATEGORY_ID }],
          chain: [],
        },
        {
          model: 'Policy',
          method: 'exists',
          args: [{ category_id: CATEGORY_ID }],
          chain: [['session', session]],
        },
      ]);

      const none = await wired({ exists: null });
      await expect(none.port.policyExists(CATEGORY_HEX, null)).resolves.toBe(
        false,
      );
    });
  });

  describe('writePolicy', () => {
    it('sends findOneAndUpdate({ category_id }, { $set, $unset }, { upsert, returnDocument, setDefaultsOnInsert }).lean(), keys in order, the blocks as given', async () => {
      const { port, calls } = await wired({ findOneAndUpdate: null });
      await port.writePolicy(
        CATEGORY_HEX,
        { terms: TERMS, banner: BANNER, insert: true },
        null,
      );
      await port.writePolicy(
        CATEGORY_HEX,
        { banner: BANNER, clearTerms: true, insert: false },
        null,
      );
      await port.writePolicy(
        CATEGORY_HEX,
        { clearTerms: true, clearBanner: true, insert: false },
        null,
      );

      expect(calls).toEqual([
        {
          model: 'Policy',
          method: 'findOneAndUpdate',
          args: [
            { category_id: CATEGORY_ID },
            { $set: { banner: BANNER, terms: TERMS } },
            {
              upsert: true,
              returnDocument: 'after',
              setDefaultsOnInsert: true,
            },
          ],
          chain: [['lean']],
        },
        {
          model: 'Policy',
          method: 'findOneAndUpdate',
          args: [
            { category_id: CATEGORY_ID },
            { $set: { banner: BANNER }, $unset: { terms: 1 } },
            {
              upsert: false,
              returnDocument: 'after',
              setDefaultsOnInsert: true,
            },
          ],
          chain: [['lean']],
        },
        {
          model: 'Policy',
          method: 'findOneAndUpdate',
          args: [
            { category_id: CATEGORY_ID },
            { $set: {}, $unset: { banner: 1, terms: 1 } },
            {
              upsert: false,
              returnDocument: 'after',
              setDefaultsOnInsert: true,
            },
          ],
          chain: [['lean']],
        },
      ]);
      const [first, second, third] = calls.map((call) => call.args);
      expect(Object.keys(first[1] as object)).toEqual(['$set']);
      expect(Object.keys((first[1] as { $set: object }).$set)).toEqual([
        'banner',
        'terms',
      ]);
      expect((first[1] as { $set: { banner: unknown } }).$set.banner).toBe(
        BANNER,
      );
      expect(Object.keys(first[2] as object)).toEqual([
        'upsert',
        'returnDocument',
        'setDefaultsOnInsert',
      ]);
      expect(Object.keys(second[1] as object)).toEqual(['$set', '$unset']);
      expect(Object.keys((third[1] as { $unset: object }).$unset)).toEqual([
        'banner',
        'terms',
      ]);
    });

    it("adds the run's session as the last option with a token, and answers the row after the write as a plain row", async () => {
      const policyId = new Types.ObjectId();
      const { port, calls } = await wired({
        findOneAndUpdate: { _id: policyId, category_id: CATEGORY_ID },
      });
      await expect(
        port.writePolicy(CATEGORY_HEX, { terms: TERMS, insert: true }, token),
      ).resolves.toEqual({
        _id: policyId.toHexString(),
        category_id: CATEGORY_HEX,
      });
      expect(Object.keys(calls[0].args[2] as object)).toEqual([
        'upsert',
        'returnDocument',
        'setDefaultsOnInsert',
        'session',
      ]);
      expect((calls[0].args[2] as { session: unknown }).session).toBe(session);
      expect(calls[0].chain).toEqual([['lean']]);
    });

    it('turns a duplicate key in a run into DuplicateKeyError and poisons the token; outside a run the store error leaves as it is', async () => {
      const duplicate = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      const { port } = await wired({ findOneAndUpdate: duplicate });

      const inRun = await port
        .writePolicy(CATEGORY_HEX, { terms: TERMS, insert: true }, token)
        .catch((error: unknown) => error);
      expect(inRun).toBeInstanceOf(DuplicateKeyError);
      expect((inRun as DuplicateKeyError).cause).toBe(duplicate);
      let afterUse: unknown;
      try {
        mongoSessionOf(token);
      } catch (error) {
        afterUse = error;
      }
      expect(afterUse).toBe(inRun);

      await expect(
        port.writePolicy(CATEGORY_HEX, { terms: TERMS, insert: true }, null),
      ).rejects.toBe(duplicate);
    });

    it('lets any other store error in a run leave as it is, and leaves the token alive', async () => {
      const failure = Object.assign(new Error('write conflict'), { code: 112 });
      const { port } = await wired({ findOneAndUpdate: failure });

      await expect(
        port.writePolicy(CATEGORY_HEX, { terms: TERMS, insert: true }, token),
      ).rejects.toBe(failure);
      expect(mongoSessionOf(token)).toBe(session);
    });
  });

  describe('deletePolicy', () => {
    it('sends policies.deleteOne({ category_id }) and answers whether it deleted a row', async () => {
      const { port, calls } = await wired({ deleteOne: { deletedCount: 1 } });
      await expect(port.deletePolicy(CATEGORY_HEX)).resolves.toBe(true);
      expect(calls).toEqual([
        {
          model: 'Policy',
          method: 'deleteOne',
          args: [{ category_id: CATEGORY_ID }],
          chain: [],
        },
      ]);

      const none = await wired({ deleteOne: { deletedCount: 0 } });
      await expect(none.port.deletePolicy(CATEGORY_HEX)).resolves.toBe(false);
    });
  });
});
