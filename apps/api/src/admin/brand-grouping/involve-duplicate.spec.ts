import { Types } from 'mongoose';

import {
  duplicateHeldElsewhereOf,
  involveDuplicateFilter,
  rowsSplitFromDuplicates,
} from './involve-duplicate';

const P = new Types.ObjectId();
const D = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();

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
});
