import { Types } from 'mongoose';

import { FakeCategoryIntegrityStore } from './fake-category-integrity-store';

/**
 * #6462 Part 10. The in-memory store reads `{ $eq: value }` as MongoDB does:
 * as the equality it is when matching and in the row an upsert inserts, and
 * it refuses an `$eq` it would have to guess at.
 */
describe('FakeCategoryIntegrityStore and $eq (#6462 Part 10)', () => {
  type Row = Record<string, unknown>;
  type Model = {
    findOne(filter: Row): PromiseLike<Row | null>;
    findOneAndUpdate(
      filter: Row,
      update: Row,
      options: { upsert?: boolean; returnDocument: 'after' },
    ): PromiseLike<Row | null>;
  };

  it('matches a row through each $eq condition, and no other row', async () => {
    const store = new FakeCategoryIntegrityStore();
    const id = new Types.ObjectId();
    // The decoy is stored first, so a match that ignored the id would find it.
    store.categories.push(
      { _id: new Types.ObjectId(), name: 'Food', revision: 3 },
      { _id: id, name: 'Travel', revision: 3 },
    );
    const categories = store.categoryModel() as Model;

    await expect(
      categories.findOne({ _id: { $eq: id }, revision: { $eq: 3 } }),
    ).resolves.toEqual({ _id: id, name: 'Travel', revision: 3 });
    await expect(
      categories.findOne({ _id: { $eq: id }, revision: { $eq: 4 } }),
    ).resolves.toBeNull();
  });

  it('stores the $eq equalities of the filter in the row an upsert inserts', async () => {
    const store = new FakeCategoryIntegrityStore();
    const commands = store.commandModel() as Model;

    const row = await commands.findOneAndUpdate(
      { request_key: { $eq: 'the-key' }, status: 'processing' },
      { $setOnInsert: { attempts: 1 } },
      { upsert: true, returnDocument: 'after' },
    );

    expect(row).toEqual({
      _id: expect.any(Types.ObjectId),
      request_key: 'the-key',
      status: 'processing',
      attempts: 1,
    });
  });

  it('refuses an $eq beside another operator, or on a pattern or a document', async () => {
    const store = new FakeCategoryIntegrityStore();
    const categories = store.categoryModel() as Model;

    for (const condition of [
      { $eq: 3, $gt: 1 },
      { $eq: /travel/ },
      { $eq: { nested: true } },
    ]) {
      // The query matches when it is awaited, so the refusal is a rejection.
      await expect(
        Promise.resolve(categories.findOne({ revision: condition })),
      ).rejects.toThrow(/fake category integrity store: \$eq/);
    }
  });
});
