import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandGroupingAdapter } from './brand-grouping.mongo.adapter';
import {
  duplicateHeldElsewhereOf,
  involveDuplicateFilter,
  rowsSplitFromDuplicates,
} from './involve-duplicate';
import { FakeBrandGroupingStore } from './testing/fake-brand-grouping-models';

const P = new Types.ObjectId();
const D = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();

/** A query chain resolving to `rows`, recording the session it is given. */
function chain(rows: unknown[]) {
  const query: Record<string, jest.Mock> = {};
  for (const step of ['select', 'session', 'lean']) {
    query[step] = jest.fn(() => query);
  }
  query.exec = jest.fn().mockResolvedValue(rows);
  return query;
}

describe("Involve's legacy duplicate row (#5549)", () => {
  it('reads the other Involve rows of the same campaigns, never the rows themselves', () => {
    expect(
      involveDuplicateFilter([
        { _id: P, source: 'involve', offer_id: 7208 },
        { _id: D, offer_id: 7208 },
      ]),
    ).toEqual({
      source: { $in: ['involve', null] },
      offer_id: { $in: [7208] },
      _id: { $nin: [P, D] },
    });
  });

  it('reads nothing for another partner, a manual row or a row with no campaign id', () => {
    for (const row of [
      { _id: P, source: 'optimise', offer_id: 7208 },
      { _id: P, source: 'manual', offer_id: 7208 },
      { _id: P, source: 'involve' },
      { _id: P, source: 'involve', offer_id: 0 },
    ]) {
      expect(involveDuplicateFilter([row])).toBeNull();
    }
  });

  it('a row is split when its duplicate is in another brand, not when it is in the target brand or in none', () => {
    const row = { _id: P, source: 'involve', offer_id: 7208 };
    const duplicates = [{ offer_id: 7208, brand_id: SHOPEE }];
    expect(rowsSplitFromDuplicates([row], duplicates, LAZADA)).toEqual(
      new Set([String(P)]),
    );
    expect(rowsSplitFromDuplicates([row], duplicates, SHOPEE)).toEqual(
      new Set(),
    );
    // A new brand (no id yet) is another brand.
    expect(rowsSplitFromDuplicates([row], duplicates, null)).toEqual(
      new Set([String(P)]),
    );
    expect(
      rowsSplitFromDuplicates([row], [{ offer_id: 7208 }], LAZADA),
    ).toEqual(new Set());
    expect(
      rowsSplitFromDuplicates(
        [row],
        [{ offer_id: 7208, brand_id: null }],
        null,
      ),
    ).toEqual(new Set());
  });

  it('names the duplicate held by another brand, and none when it is in no brand or in this one', () => {
    const row = { _id: P, source: 'involve', offer_id: 7208 };
    expect(
      duplicateHeldElsewhereOf(
        [row],
        [{ _id: D, offer_id: 7208, brand_id: SHOPEE }],
        LAZADA,
      ),
    ).toEqual({ row: String(P), duplicate: String(D), brand: String(SHOPEE) });
    expect(
      duplicateHeldElsewhereOf(
        [row],
        [{ _id: D, offer_id: 7208, brand_id: SHOPEE }],
        SHOPEE,
      ),
    ).toBeNull();
    expect(
      duplicateHeldElsewhereOf([row], [{ _id: D, offer_id: 7208 }], LAZADA),
    ).toBeNull();
    expect(
      duplicateHeldElsewhereOf(
        [row],
        [{ _id: D, offer_id: 9999, brand_id: SHOPEE }],
        LAZADA,
      ),
    ).toBeNull();
  });

  it('holds the duplicate only while it is in no brand or in this one, in the given session', async () => {
    const find = jest.fn(() => chain([{ _id: D }]));
    const offerModel = {
      find,
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const store = FakeBrandGroupingStore.working();
    const adapter = new MongoBrandGroupingAdapter(
      offerModel as never,
      store.brandModel as never,
      store.groupingModel as never,
      store.routeModel as never,
    );
    const row = { _id: String(P), source: 'involve', offer_id: 7208 };

    let found = false;
    await new MongoTransactionAdapter(store.connection as never).run(
      async (tx) => {
        found = await adapter.holdDuplicates([row], String(LAZADA), tx);
      },
    );
    expect(found).toBe(true);
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: D, brand_id: { $in: [null, LAZADA] } },
      { $set: { updatedAt: expect.any(Date) } },
      { session: expect.anything() },
    );
    // The read and the write run in the one session of the token.
    const session = (offerModel.updateOne.mock.calls as unknown[][])[0][2] as {
      session: unknown;
    };
    const readQuery = find.mock.results[0].value as Record<string, jest.Mock>;
    expect(readQuery.session).toHaveBeenCalledWith(session.session);

    offerModel.updateOne.mockResolvedValue({ matchedCount: 0 });
    await expect(
      adapter.holdDuplicates([row], String(LAZADA), null),
    ).resolves.toBe(false);
  });
});
