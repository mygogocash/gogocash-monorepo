import { Types } from 'mongoose';

import { writeLineOnce } from './partner-reversal-line';

/**
 * 18B (#4812) slice 2: `writeLineOnce` says whether this call stored the line,
 * so the referral bonus clawback tells the inviter once per line: never for a
 * line that was already there, or that a racing writer stored first.
 */
describe('writeLineOnce says created or existed (18B slice 2, #4812)', () => {
  const USER = new Types.ObjectId('64b0000000000000000018b1');
  const KEY = 'referral-bonus-reversal:64b0000000000000000018a1:1:take_back';
  const DOC = { user_id: USER, idempotency_key: KEY, amount: 10.5 };
  const storeWith = (existing: unknown, create: jest.Mock) => ({
    findOne: jest
      .fn()
      .mockReturnValue({ lean: jest.fn().mockResolvedValue(existing) }),
    create,
  });

  it('given no line under the key > then it stores one and says created', async () => {
    const create = jest.fn().mockResolvedValue({});
    const store = storeWith(null, create);
    await expect(writeLineOnce(store, USER, KEY, DOC)).resolves.toBe('created');
    expect(store.findOne).toHaveBeenCalledWith({
      user_id: USER,
      idempotency_key: KEY,
    });
    expect(create).toHaveBeenCalledWith(DOC);
  });

  it('given a line already under the key > then it stores nothing and says existed', async () => {
    const create = jest.fn();
    await expect(
      writeLineOnce(storeWith({ _id: 'line-1' }, create), USER, KEY, DOC),
    ).resolves.toBe('existed');
    expect(create).not.toHaveBeenCalled();
  });

  it('given a racing writer that stored the key first > then the duplicate key says existed', async () => {
    const create = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
    await expect(
      writeLineOnce(storeWith(null, create), USER, KEY, DOC),
    ).resolves.toBe('existed');
  });

  it('given any other write error > then it is thrown, never read as written', async () => {
    const create = jest.fn().mockRejectedValue(new TypeError('write failed'));
    await expect(
      writeLineOnce(storeWith(null, create), USER, KEY, DOC),
    ).rejects.toThrow('write failed');
  });
});
