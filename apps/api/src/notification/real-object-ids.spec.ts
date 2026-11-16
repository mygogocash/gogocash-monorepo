import { mongo, Types } from 'mongoose';

import { isRealObjectId, realObjectIds } from './real-object-ids';

/** #6400 Part 13: what counts as an id for the calls that delete or change device rows. */
describe('real object ids', () => {
  const id = new Types.ObjectId();

  it('an ObjectId counts, from Mongoose or from the driver, and so does the 24-hex text of one', () => {
    expect(isRealObjectId(id)).toBe(true);
    expect(isRealObjectId(new mongo.ObjectId())).toBe(true);
    expect(isRealObjectId(id.toHexString())).toBe(true);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
    ['a word', 'not-an-id'],
    ['12 characters, which a loose check would cast', 'abcdefghijkl'],
    ['a number', 12],
    ['an empty object', {}],
    ['a query operator', { $ne: null }],
    ['a list', [id]],
  ])('%s does not count', (_name, value) => {
    expect(isRealObjectId(value)).toBe(false);
  });

  it('a list keeps its real ids in order and drops the rest', () => {
    const other = new Types.ObjectId();
    expect(
      realObjectIds([undefined, id, null, 'not-an-id', other, {}]),
    ).toEqual([id, other]);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty list', []],
    ['a list of nothing real', [undefined, null, '', {}]],
    ['a single id that is not a list', id],
    ['a string', 'abc'],
  ])('%s holds no real id', (_name, value) => {
    expect(realObjectIds(value)).toEqual([]);
  });
});
