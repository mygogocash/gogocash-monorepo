import { Types } from 'mongoose';

import {
  duplicateHeldElsewhereOf,
  holdInvolveDuplicates,
  involveDuplicateFilter,
  rowsSplitFromDuplicate,
  rowsSplitFromDuplicateOf,
} from './involve-duplicate';

const P = new Types.ObjectId();
const D = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();

/** A query chain resolving to `rows`. */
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

  it('reads a row with a null source as an Involve row, like one with no source (#6402 Part 39)', () => {
    const filter = {
      source: { $in: ['involve', null] },
      offer_id: { $in: [7208] },
      _id: { $nin: [P] },
    };
    expect(
      involveDuplicateFilter([{ _id: P, source: null, offer_id: 7208 }]),
    ).toEqual(filter);
    expect(involveDuplicateFilter([{ _id: P, offer_id: 7208 }])).toEqual(
      filter,
    );
    // Another partner's row beside it gives no campaign id to the filter.
    expect(
      involveDuplicateFilter([
        { _id: P, source: null, offer_id: 7208 },
        { _id: D, source: 'optimise', offer_id: 7300 },
      ]),
    ).toEqual({ ...filter, _id: { $nin: [P, D] } });
    expect(
      rowsSplitFromDuplicateOf(
        [{ _id: P, source: null, offer_id: 7208 }],
        [{ offer_id: 7208, brand_id: SHOPEE }],
        LAZADA,
      ),
    ).toEqual(new Set([String(P)]));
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

  it('a row is split when its duplicate is in another brand, not when it is in the target brand or in none', async () => {
    const offerModel = {
      find: jest.fn(() => chain([{ offer_id: 7208, brand_id: SHOPEE }])),
    };
    const row = { _id: P, source: 'involve', offer_id: 7208 };
    await expect(
      rowsSplitFromDuplicate(offerModel as never, [row], LAZADA),
    ).resolves.toEqual(new Set([String(P)]));
    await expect(
      rowsSplitFromDuplicate(offerModel as never, [row], SHOPEE),
    ).resolves.toEqual(new Set());
    // A new brand (no id yet) is another brand.
    await expect(
      rowsSplitFromDuplicate(offerModel as never, [row], null),
    ).resolves.toEqual(new Set([String(P)]));

    offerModel.find.mockReturnValue(chain([{ offer_id: 7208 }]));
    await expect(
      rowsSplitFromDuplicate(offerModel as never, [row], LAZADA),
    ).resolves.toEqual(new Set());
  });

  it('holds the duplicate only while it is in no brand or in this one, in the given session', async () => {
    const offerModel = {
      find: jest.fn(() => chain([{ _id: D }])),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const row = { _id: P, source: 'involve', offer_id: 7208 };

    await expect(
      holdInvolveDuplicates(offerModel as never, [row], LAZADA, 's1' as never),
    ).resolves.toBe(true);
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: D, brand_id: { $in: [null, LAZADA] } },
      { $set: { updatedAt: expect.any(Date) } },
      { session: 's1' },
    );

    offerModel.updateOne.mockResolvedValue({ matchedCount: 0 });
    await expect(
      holdInvolveDuplicates(offerModel as never, [row], LAZADA),
    ).resolves.toBe(false);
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
        [{ _id: D, offer_id: 7208, brand_id: null }],
        LAZADA,
      ),
    ).toBeNull();
    expect(
      duplicateHeldElsewhereOf(
        [row],
        [{ _id: D, offer_id: 9999, brand_id: SHOPEE }],
        LAZADA,
      ),
    ).toBeNull();
  });

  it('answers the rows split from a duplicate held by another brand (#6402 Part 39)', () => {
    const row = { _id: P, source: 'involve', offer_id: 7208 };
    const other = { _id: D, source: 'involve', offer_id: 7300 };
    const held = [{ offer_id: 7208, brand_id: SHOPEE }];
    expect(rowsSplitFromDuplicateOf([row, other], held, LAZADA)).toEqual(
      new Set([String(P)]),
    );
    expect(rowsSplitFromDuplicateOf([row, other], held, null)).toEqual(
      new Set([String(P)]),
    );
    expect(rowsSplitFromDuplicateOf([row], held, SHOPEE)).toEqual(new Set());
    expect(
      rowsSplitFromDuplicateOf([row], [{ offer_id: 7208 }], LAZADA),
    ).toEqual(new Set());
    expect(
      rowsSplitFromDuplicateOf(
        [row],
        [{ offer_id: 7208, brand_id: null }],
        null,
      ),
    ).toEqual(new Set());
    expect(
      rowsSplitFromDuplicateOf(
        [{ _id: P, source: 'accesstrade', offer_id: 7208 }],
        held,
        LAZADA,
      ),
    ).toEqual(new Set());
  });
});
