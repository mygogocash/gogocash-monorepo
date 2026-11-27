import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAdminCategoryAdapter } from './admin-category.mongo.adapter';
import { FakeCategoryStore } from './testing/fake-admin-category-models';

/**
 * #6402 Part 28: each method of `MongoAdminCategoryAdapter` sends the call
 * `AdminService` sent before the move, call for call: the same model method,
 * the same arguments (the admin's id text where main passed it, an ObjectId
 * where main built one), the same options, and the same chain (lean or
 * hydrated, `.exec()` or the query awaited as it is, the session, the read
 * preference). The in-memory model (`testing/fake-admin-category-models.ts`)
 * keeps every call and refuses anything else.
 *
 * The legacy save's duplicate check is main's, branch by branch: only a code
 * 11000 on the error itself, on a save that carries a name, is the named
 * duplicate; a nameless duplicate, another code (50, 11001), a duplicate
 * only inside `writeErrors` and an error that is no object all reject with
 * the store's own error, which is no `HttpException`. In the run a duplicate
 * becomes `DuplicateKeyError` and spoils the token; any other failure leaves
 * as the store threw it.
 */
const ID = '6428fa000000000000000001';
const SEEDED = new Date('2026-11-01T05:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(ID),
    name: 'Synthetic Category 1',
    name_normalized: 'synthetic category 1',
    lifecycle_status: 'active',
    revision: 1,
    image: 'https://media.example.invalid/categories/1.png',
    banner: 'https://media.example.invalid/categories/1-wide.png',
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** A model whose one write rejects with `error`, by the chain the adapter sends. */
function refusingModel(error: unknown) {
  return {
    findByIdAndUpdate: () => ({ exec: () => Promise.reject(error) }),
    findOneAndUpdate: () => ({ lean: () => Promise.reject(error) }),
  };
}

const storeError = (code: unknown, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`synthetic store error ${String(code)}`), {
    name: 'MongoServerError',
    code,
    ...extra,
  });

/** What a promise rejected with; fails the test when it resolves. */
async function rejectionOf(answer: Promise<unknown>): Promise<unknown> {
  let error: unknown;
  let rejected = false;
  try {
    await answer;
  } catch (thrown) {
    rejected = true;
    error = thrown;
  }
  expect(rejected).toBe(true);
  return error;
}

describe('MongoAdminCategoryAdapter call shapes (#6402 Part 28)', () => {
  let store: FakeCategoryStore;
  let adapter: MongoAdminCategoryAdapter;
  const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
    new MongoTransactionAdapter(store.connection as never).run(fn);

  beforeEach(() => {
    store = FakeCategoryStore.working();
    adapter = new MongoAdminCategoryAdapter(store.categoryModel as never);
    store.insert([row()]);
  });

  it("storedCategory: findById(the admin's text), lean, awaited as the query", async () => {
    const answer = await adapter.storedCategory(ID.toUpperCase());
    expect(store.calls).toEqual([
      { method: 'findById', args: [ID.toUpperCase()], chain: ['lean', 'then'] },
    ]);
    expect(answer).toEqual(row());
  });

  it("categoryToEdit: findById(the admin's text), hydrated, .exec(), answered as the document's toObject()", async () => {
    store.reset();
    store.insert([row({ image: 7, revision: '1' })]);
    const answer = (await adapter.categoryToEdit(ID)) as Record<
      string,
      unknown
    >;
    expect(store.calls).toEqual([
      { method: 'findById', args: [ID], chain: ['exec'] },
    ]);
    expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
    expect(answer.image).toBe('7');
    expect(answer.revision).toBe(1);
  });

  it('saveLegacyCategory with a name: findByIdAndUpdate(ObjectId, { name, image, banner }, { returnDocument: after }), .exec(), no session', async () => {
    await adapter.saveLegacyCategory(ID, {
      name: 'Synthetic Renamed',
      image: 'https://media.example.invalid/new.png',
      banner: 'https://media.example.invalid/new-wide.png',
    });
    expect(store.calls).toEqual([
      {
        method: 'findByIdAndUpdate',
        args: [
          new Types.ObjectId(ID),
          {
            name: 'Synthetic Renamed',
            image: 'https://media.example.invalid/new.png',
            banner: 'https://media.example.invalid/new-wide.png',
          },
          { returnDocument: 'after' },
        ],
        chain: ['exec'],
      },
    ]);
    expect(
      Object.keys(store.calls[0].args[1] as Record<string, unknown>),
    ).toEqual(['name', 'image', 'banner']);
  });

  it('saveLegacyCategory with no name: the update has no name key, the image and the banner in that order, an undefined banner kept as a key', async () => {
    await adapter.saveLegacyCategory(ID, {
      image: 'https://media.example.invalid/new.png',
      banner: undefined,
    });
    const update = store.calls[0].args[1] as Record<string, unknown>;
    expect(Object.keys(update)).toEqual(['image', 'banner']);
    expect(update.banner).toBeUndefined();
  });

  it('activeCategoryInRun: findOne({ _id: ObjectId, lifecycle_status: active }) with the run session, lean, awaited as the query', async () => {
    await run((tx) => adapter.activeCategoryInRun(ID, tx));
    expect(store.calls).toEqual([
      {
        method: 'findOne',
        args: [{ _id: new Types.ObjectId(ID), lifecycle_status: 'active' }],
        chain: ['session', 'lean', 'then'],
      },
    ]);
  });

  it('saveCategoryAtRevision: findOneAndUpdate({ _id, lifecycle_status, revision as given }, { $set, $inc: { revision: 1 } }, { returnDocument: after, session }), lean, awaited as the query', async () => {
    const set = { image: 'https://media.example.invalid/fresh.png' };
    await run((tx) => adapter.saveCategoryAtRevision(ID, 1, set, tx));
    expect(store.calls).toEqual([
      {
        method: 'findOneAndUpdate',
        args: [
          {
            _id: new Types.ObjectId(ID),
            lifecycle_status: 'active',
            revision: 1,
          },
          { $set: set, $inc: { revision: 1 } },
          { returnDocument: 'after', session: '<the run session>' },
        ],
        chain: ['lean', 'then'],
      },
    ]);
    const [filter, update] = store.calls[0].args as Array<
      Record<string, unknown>
    >;
    expect(Object.keys(filter)).toEqual([
      '_id',
      'lifecycle_status',
      'revision',
    ]);
    expect(Object.keys(update)).toEqual(['$set', '$inc']);
  });

  it('saveCategoryAtRevision hands the revision to the store as the active read answered it: a text revision stays text in the filter', async () => {
    await run((tx) => adapter.saveCategoryAtRevision(ID, '1', {}, tx));
    expect((store.calls[0].args[0] as Record<string, unknown>).revision).toBe(
      '1',
    );
  });

  it("committedCategory: findById(ObjectId), read('primary'), lean, awaited as the query", async () => {
    await adapter.committedCategory(ID);
    expect(store.calls).toEqual([
      {
        method: 'findById',
        args: [new Types.ObjectId(ID)],
        chain: ['read', 'lean', 'then'],
      },
    ]);
  });

  it('works with a token bridged from a session whose transaction is open (mongoTokenFor), on that session', async () => {
    const session = await store.startSession();
    let seen: unknown;
    await session.withTransaction(async () => {
      const tx = mongoTokenFor(session as never);
      seen = mongoSessionOf(tx);
      await adapter.activeCategoryInRun(ID, tx);
      await adapter.saveCategoryAtRevision(ID, 1, { banner: 'x' }, tx);
    });
    expect(seen).toBe(session);
    expect(store.calls.map((call) => call.method)).toEqual([
      'findOne',
      'findOneAndUpdate',
    ]);
    expect(store.rows()[0].revision).toBe(2);
  });

  describe("the legacy save's duplicate: main's check, branch by branch", () => {
    const edit = (name?: string) => ({
      ...(name !== undefined ? { name } : {}),
      image: 'https://media.example.invalid/new.png',
      banner: 'https://media.example.invalid/new-wide.png',
    });

    it("a code 11000 on a save that carries a name answers 'duplicate'", async () => {
      const refusing = new MongoAdminCategoryAdapter(
        refusingModel(storeError(11000)) as never,
      );
      await expect(
        refusing.saveLegacyCategory(ID, edit('Synthetic Taken')),
      ).resolves.toEqual({ outcome: 'duplicate' });
    });

    it.each<[string, unknown, string | undefined]>([
      [
        'a code 11000 on a save that carries no name',
        storeError(11000),
        undefined,
      ],
      [
        'a code 50 on a save that carries a name',
        storeError(50),
        'Synthetic Taken',
      ],
      [
        'a code 11001 on a save that carries a name',
        storeError(11001),
        'Synthetic Taken',
      ],
      [
        'a duplicate only inside writeErrors, on a save that carries a name',
        storeError(undefined, { writeErrors: [{ code: 11000 }] }),
        'Synthetic Taken',
      ],
      [
        'a rejection that is no object, on a save that carries a name',
        'synthetic refusal',
        'Synthetic Taken',
      ],
    ])(
      '%s rejects with the store error itself, no HttpException',
      async (_case, error, name) => {
        const refusing = new MongoAdminCategoryAdapter(
          refusingModel(error) as never,
        );
        const failure = await rejectionOf(
          refusing.saveLegacyCategory(ID, edit(name)),
        );
        expect(failure).toBe(error);
        expect(failure).not.toBeInstanceOf(HttpException);
      },
    );
  });

  describe('the save by revision in a run', () => {
    it('a duplicate key rejects with DuplicateKeyError, its cause the store error, and spoils the token', async () => {
      const duplicate = storeError(11000);
      const refusing = new MongoAdminCategoryAdapter(
        refusingModel(duplicate) as never,
      );
      const thrown: unknown[] = [];
      await expect(
        run(async (tx) => {
          thrown.push(
            await rejectionOf(refusing.saveCategoryAtRevision(ID, 1, {}, tx)),
          );
          try {
            mongoSessionOf(tx);
          } catch (error) {
            thrown.push(error);
          }
          throw thrown[0];
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(thrown[0]).toBeInstanceOf(DuplicateKeyError);
      expect((thrown[0] as DuplicateKeyError).cause).toBe(duplicate);
      expect(thrown[1]).toBe(thrown[0]);
    });

    it.each([
      ['a code 50', storeError(50)],
      ['a write conflict (112)', storeError(112)],
    ])(
      '%s rejects with the store error itself and leaves the token usable',
      async (_case, error) => {
        const refusing = new MongoAdminCategoryAdapter(
          refusingModel(error) as never,
        );
        let failure: unknown;
        let session: unknown;
        await run(async (tx) => {
          failure = await rejectionOf(
            refusing.saveCategoryAtRevision(ID, 1, {}, tx),
          );
          session = mongoSessionOf(tx);
        });
        expect(failure).toBe(error);
        expect(session).toBeDefined();
      },
    );
  });

  it('logs nothing on any duplicate or rethrow path: no Nest level, no console, no stream write', async () => {
    const edit = (name?: string) => ({
      ...(name !== undefined ? { name } : {}),
      image: 'https://media.example.invalid/new.png',
      banner: 'https://media.example.invalid/new-wide.png',
    });
    const capture = captureEveryLog();
    try {
      for (const [error, name] of [
        [storeError(11000), 'Synthetic Taken'],
        [storeError(11000), undefined],
        [storeError(50), 'Synthetic Taken'],
        [storeError(11001), 'Synthetic Taken'],
        [
          storeError(undefined, { writeErrors: [{ code: 11000 }] }),
          'Synthetic Taken',
        ],
        ['synthetic store error as text', 'Synthetic Taken'],
      ] as Array<[unknown, string | undefined]>) {
        await new MongoAdminCategoryAdapter(refusingModel(error) as never)
          .saveLegacyCategory(ID, edit(name))
          .catch(() => undefined);
      }
      for (const error of [storeError(11000), storeError(50)]) {
        await run((tx) =>
          new MongoAdminCategoryAdapter(
            refusingModel(error) as never,
          ).saveCategoryAtRevision(ID, 1, {}, tx),
        ).catch(() => undefined);
      }
      expect(capture.calls).toStrictEqual([]);
      expect(capture.writes).toStrictEqual([]);
      expect(capture.dump()).not.toContain('synthetic store error');
    } finally {
      capture.restore();
    }
  });
});
