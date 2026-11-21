import { Types } from 'mongoose';

import { MongoCategoryOrderAdapter } from './category-order.mongo.adapter';

/**
 * #6402 Part 26: what `MongoCategoryOrderAdapter` sends, call by call,
 * against main's `CategoryOrderService` (`category-order.service.ts` before
 * the move, lines 51-55 and 75-82): the model method, every argument, the
 * filter and the operations in their key order (as JSON text), and what is
 * chained (`select`, `lean`, `exec`). These are the adapter's own pins; the
 * shared contract checks answers only, so a Stage 2 adapter's spec pins its
 * own calls. The model stand-in records its chain; the write answers a plain
 * promise, so anything chained on it fails here.
 */
type Chain = Array<[string, unknown[]]>;

function query(value: unknown) {
  const chain: Chain = [];
  const q = {
    chain,
    select: (...args: unknown[]) => (chain.push(['select', args]), q),
    lean: (...args: unknown[]) => (chain.push(['lean', args]), q),
    exec: (...args: unknown[]) => (
      chain.push(['exec', args]),
      Promise.resolve(value)
    ),
  };
  return q;
}

/** Main's read filter, as JSON text in the order its keys were written. */
const MAIN_FILTER_TEXT =
  '{"$or":[{"lifecycle_status":"active"},{"lifecycle_status":{"$exists":false}}]}';

const ID_A = '6426e1000000000000000001';
const ID_B = '6426e1000000000000000002';
const ID_C = '6426e1000000000000000003';

function adapterWith() {
  const categoryModel = { find: jest.fn(), bulkWrite: jest.fn() };
  const adapter = new MongoCategoryOrderAdapter(categoryModel as never);
  return { categoryModel, adapter };
}

/**
 * A promise already rejected with `error`, its rejection handled: a mutant
 * that drops the adapter's `await` then fails a named test here instead of
 * leaving a rejection unhandled, which crashes the Jest worker.
 */
function rejectedWith(error: Error): Promise<never> {
  const rejected = Promise.reject(error);
  rejected.catch(() => undefined);
  return rejected;
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('MongoCategoryOrderAdapter: the calls it sends (#6402 Part 26)', () => {
  describe('the read of the active categories', () => {
    it("sends find(main's filter), then select('_id sort_order'), lean() and exec()", async () => {
      const m = adapterWith();
      const q = query([]);
      m.categoryModel.find.mockReturnValue(q);

      await m.adapter.activeCategories();

      expect(m.categoryModel.find.mock.calls).toHaveLength(1);
      expect(m.categoryModel.find.mock.calls[0]).toHaveLength(1);
      expect(JSON.stringify(m.categoryModel.find.mock.calls[0][0])).toBe(
        MAIN_FILTER_TEXT,
      );
      expect(q.chain).toEqual([
        ['select', ['_id sort_order']],
        ['lean', []],
        ['exec', []],
      ]);
      expect(m.categoryModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('answers each lean row as it came, with its id as text in its place', async () => {
      const m = adapterWith();
      m.categoryModel.find.mockReturnValue(
        query([
          { _id: new Types.ObjectId(ID_A), sort_order: 2 },
          { _id: new Types.ObjectId(ID_B) },
          { sort_order: null, _id: new Types.ObjectId(ID_C) },
          { _id: 7, sort_order: 0 },
        ]),
      );

      const rows = await m.adapter.activeCategories();

      expect(rows).toStrictEqual([
        { _id: ID_A, sort_order: 2 },
        { _id: ID_B },
        { sort_order: null, _id: ID_C },
        { _id: '7', sort_order: 0 },
      ]);
      expect(rows.map((row) => Object.keys(row))).toEqual([
        ['_id', 'sort_order'],
        ['_id'],
        ['sort_order', '_id'],
        ['_id', 'sort_order'],
      ]);
    });

    it('settles only when the store answers', async () => {
      const m = adapterWith();
      const answer = deferred<unknown[]>();
      m.categoryModel.find.mockReturnValue({
        select: () => ({ lean: () => ({ exec: () => answer.promise }) }),
      });
      let settled = false;

      const read = m.adapter.activeCategories().then((rows) => {
        settled = true;
        return rows;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);

      answer.resolve([{ _id: new Types.ObjectId(ID_A) }]);
      await expect(read).resolves.toStrictEqual([{ _id: ID_A }]);
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = adapterWith();
      const failure = new Error('cannot build');
      m.categoryModel.find.mockImplementation(() => {
        throw failure;
      });

      const answer = m.adapter.activeCategories();

      await expect(answer).rejects.toBe(failure);
    });

    it('lets the store error reach its caller as the model threw it', async () => {
      const m = adapterWith();
      const failure = new Error('connection closed');
      m.categoryModel.find.mockReturnValue({
        select: () => ({
          lean: () => ({ exec: () => rejectedWith(failure) }),
        }),
      });

      const answer = m.adapter.activeCategories();

      await expect(answer).rejects.toBe(failure);
    });
  });

  describe('the write of the positions', () => {
    it('sends one bulkWrite of an updateOne per id, in order, setting its position, each id the text it is, and no options', async () => {
      const m = adapterWith();
      m.categoryModel.bulkWrite.mockResolvedValue({});

      await m.adapter.setPositions([ID_C, ID_A, ID_B]);

      expect(m.categoryModel.bulkWrite.mock.calls).toHaveLength(1);
      expect(m.categoryModel.bulkWrite.mock.calls[0]).toHaveLength(1);
      const [ops] = m.categoryModel.bulkWrite.mock.calls[0] as [
        Array<{ updateOne: { filter: { _id: unknown } } }>,
      ];
      expect(JSON.stringify(ops)).toBe(
        JSON.stringify([
          {
            updateOne: {
              filter: { _id: ID_C },
              update: { $set: { sort_order: 0 } },
            },
          },
          {
            updateOne: {
              filter: { _id: ID_A },
              update: { $set: { sort_order: 1 } },
            },
          },
          {
            updateOne: {
              filter: { _id: ID_B },
              update: { $set: { sort_order: 2 } },
            },
          },
        ]),
      );
      for (const op of ops) {
        expect(typeof op.updateOne.filter._id).toBe('string');
      }
      expect(m.categoryModel.find).not.toHaveBeenCalled();
    });

    it('still sends bulkWrite([]) for an empty list, as the service did', async () => {
      const m = adapterWith();
      m.categoryModel.bulkWrite.mockResolvedValue({});

      await expect(m.adapter.setPositions([])).resolves.toBeUndefined();

      expect(m.categoryModel.bulkWrite.mock.calls).toEqual([[[]]]);
    });

    it("leaves the caller's list as it was", async () => {
      const m = adapterWith();
      m.categoryModel.bulkWrite.mockResolvedValue({});
      const ids = Object.freeze([ID_B, ID_A]);

      await m.adapter.setPositions(ids);

      expect(ids).toEqual([ID_B, ID_A]);
    });

    it('settles only when the store answers, and answers nothing of its result', async () => {
      const m = adapterWith();
      const answer = deferred<unknown>();
      m.categoryModel.bulkWrite.mockReturnValue(answer.promise);
      let settled = false;

      const write = m.adapter.setPositions([ID_A]).then((value) => {
        settled = true;
        return value;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);

      answer.resolve({ matchedCount: 1, modifiedCount: 1 });
      await expect(write).resolves.toBeUndefined();
    });

    it('lets the store error reach its caller as the model threw it', async () => {
      const m = adapterWith();
      const failure = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      m.categoryModel.bulkWrite.mockReturnValue(rejectedWith(failure));

      const answer = m.adapter.setPositions([ID_A]);

      await expect(answer).rejects.toBe(failure);
    });

    it('rejects with the error of a write that cannot even be sent', async () => {
      const m = adapterWith();
      const failure = new Error('Cast to ObjectId failed');
      m.categoryModel.bulkWrite.mockImplementation(() => {
        throw failure;
      });

      const answer = m.adapter.setPositions([ID_A]);

      await expect(answer).rejects.toBe(failure);
    });
  });
});
