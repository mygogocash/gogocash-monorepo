import { Types } from 'mongoose';

import { idsNamedBy, joined } from './offer-populate-join';

/**
 * The two halves of a `populate` that a read made of plain rows repeats
 * (#6463 Part 13). `offer-coupon-read.populate-fuzz.mongo.spec.ts` compares
 * them with Mongoose's own populate on a real MongoDB; this file pins each rule
 * on its own, and CI runs it.
 */

const A = new Types.ObjectId('000000000000000000000001');
const B = new Types.ObjectId('000000000000000000000002');
const row = (offer_id?: unknown) =>
  offer_id === undefined ? {} : { offer_id };

describe('idsNamedBy', () => {
  it('adds nothing for a key that is missing, and each id once, in the order it first appears', () => {
    expect(
      idsNamedBy([row(B), row(), row(A), row(B), row(A)], 'offer_id'),
    ).toEqual([B, A]);
  });

  it('adds null for a stored null beside an id, and nothing at all when every value is null', () => {
    expect(idsNamedBy([row(A), row(null), row(null)], 'offer_id')).toEqual([
      A,
      null,
    ]);
    expect(idsNamedBy([row(null), row(null)], 'offer_id')).toEqual([]);
    expect(idsNamedBy([], 'offer_id')).toEqual([]);
  });

  it('keeps an id and the same id as text apart, and text once by value', () => {
    expect(
      idsNamedBy(
        [row(A), row(A.toHexString()), row(A.toHexString())],
        'offer_id',
      ),
    ).toEqual([A, A.toHexString()]);
  });

  it('keeps a number once by value, and every object each time it appears', () => {
    const object = { a: 1 };
    expect(
      idsNamedBy([row(7), row(7), row(object), row(object)], 'offer_id'),
    ).toEqual([7, object, object]);
  });

  it('takes the _id of an object that holds one', () => {
    expect(
      idsNamedBy([row({ _id: A }), row(A), row({ _id: B })], 'offer_id'),
    ).toEqual([A, B]);
  });

  it('adds each element of an array, nested arrays included, and nothing for an empty array', () => {
    expect(
      idsNamedBy([row([A, [B, [A]]]), row([]), row([null, B])], 'offer_id'),
    ).toEqual([A, B, null]);
  });

  it('reads only the field it is given', () => {
    expect(idsNamedBy([{ offer_id: A, user_id: B }], 'user_id')).toEqual([B]);
  });
});

describe('joined', () => {
  const byId = new Map<string, Record<string, unknown>>([
    [A.toHexString(), { _id: A, offer_name: 'A' }],
    [B.toHexString(), { _id: B, offer_name: 'B' }],
  ]);

  it('replaces a stored id by the document it names, and an id that is not stored by null', () => {
    expect(joined('offer_id', A, byId)).toEqual({
      offer_id: { _id: A, offer_name: 'A' },
    });
    expect(
      joined('offer_id', new Types.ObjectId('000000000000000000000009'), byId),
    ).toEqual({ offer_id: null });
  });

  it('finds the document of an id stored as text', () => {
    expect(joined('offer_id', B.toHexString(), byId)).toEqual({
      offer_id: { _id: B, offer_name: 'B' },
    });
  });

  it('keeps no key for a row that stores none, and null for a stored null', () => {
    expect(joined('offer_id', undefined, byId)).toEqual({});
    expect(joined('offer_id', null, byId)).toEqual({ offer_id: null });
  });

  it('names the first element of a stored array, and no key for an empty array', () => {
    expect(joined('offer_id', [B, A], byId)).toEqual({
      offer_id: { _id: B, offer_name: 'B' },
    });
    expect(joined('offer_id', [], byId)).toEqual({});
  });

  it('reads the _id of an object that holds one', () => {
    expect(joined('offer_id', { _id: A }, byId)).toEqual({
      offer_id: { _id: A, offer_name: 'A' },
    });
  });

  it('writes the key it is given', () => {
    expect(Object.keys(joined('user_id', A, byId))).toEqual(['user_id']);
  });
});
