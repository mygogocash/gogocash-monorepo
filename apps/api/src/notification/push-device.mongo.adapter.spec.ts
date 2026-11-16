import { Types } from 'mongoose';

import {
  MongoPushDeviceAdapter,
  PUSH_DEVICE_PORT_PROVIDER,
} from './push-device.mongo.adapter';
import { PushDevicePort } from './push-device.port';

/** #6400 Parts 2, 5 and 10: what the push device adapter sends, checked with no database. */
const USER = new Types.ObjectId();
const TOKEN = 'ExponentPushToken[adapter-spec]';
const SET = {
  user_id: USER,
  transport: 'expo' as const,
  platform: 'ios' as const,
  locale: 'en' as const,
  last_seen_at: new Date('2026-11-15T05:00:00.000Z'),
};
const ROW = { _id: new Types.ObjectId(), ...SET, token: TOKEN };
const hydrated = (row: object) => ({ toObject: () => row });

describe('MongoPushDeviceAdapter queries', () => {
  it('findById: findById on the id read lean, never through exec, and the row as read', async () => {
    const lean = jest.fn().mockResolvedValue(ROW);
    const model = { findById: jest.fn().mockReturnValue({ lean }) };
    const id = new Types.ObjectId();
    await expect(
      new MongoPushDeviceAdapter(model as never).findById(id),
    ).resolves.toBe(ROW);
    expect(model.findById).toHaveBeenCalledWith(id);
    expect(lean).toHaveBeenCalledWith();
  });

  it('findById: no row is null', async () => {
    const model = {
      findById: jest
        .fn()
        .mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
    };
    await expect(
      new MongoPushDeviceAdapter(model as never).findById(new Types.ObjectId()),
    ).resolves.toBeNull();
  });

  it('hasAnyFor: exists by user_id, and a found row is true', async () => {
    const model = { exists: jest.fn().mockResolvedValue({ _id: 'x' }) };
    await expect(
      new MongoPushDeviceAdapter(model as never).hasAnyFor(USER),
    ).resolves.toBe(true);
    expect(model.exists).toHaveBeenCalledWith({ user_id: USER });
  });

  it('hasAnyFor: no row is false', async () => {
    const model = { exists: jest.fn().mockResolvedValue(null) };
    await expect(
      new MongoPushDeviceAdapter(model as never).hasAnyFor(USER),
    ).resolves.toBe(false);
  });

  it('upsertByToken: filters on the token alone, $set as given, $unset only when clearing, and upserts with defaults', async () => {
    const model = {
      findOneAndUpdate: jest.fn().mockResolvedValue(hydrated(ROW)),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);

    await expect(
      adapter.upsertByToken(TOKEN, { set: SET, clearSubscription: true }),
    ).resolves.toEqual({ outcome: 'saved', row: ROW });
    expect(model.findOneAndUpdate).toHaveBeenLastCalledWith(
      { token: TOKEN },
      { $set: SET, $unset: { subscription: '' } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );

    const subscription = {
      endpoint: 'https://x',
      keys: { p256dh: 'p', auth: 'a' },
    };
    await adapter.upsertByToken(TOKEN, {
      set: { ...SET, subscription },
      clearSubscription: false,
    });
    expect(model.findOneAndUpdate).toHaveBeenLastCalledWith(
      { token: TOKEN },
      { $set: { ...SET, subscription } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
  });

  it('upsertByToken: no row back is none, and a duplicate key (11000) is named', async () => {
    const none = { findOneAndUpdate: jest.fn().mockResolvedValue(null) };
    await expect(
      new MongoPushDeviceAdapter(none as never).upsertByToken(TOKEN, {
        set: SET,
        clearSubscription: true,
      }),
    ).resolves.toEqual({ outcome: 'none' });

    const duplicate = {
      findOneAndUpdate: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('E11000'), { code: 11000 })),
    };
    await expect(
      new MongoPushDeviceAdapter(duplicate as never).upsertByToken(TOKEN, {
        set: SET,
        clearSubscription: true,
      }),
    ).resolves.toEqual({ outcome: 'duplicate' });
  });

  it.each([
    ['another code', Object.assign(new Error('boom'), { code: 50 })],
    [
      '11001, which the old code did not read',
      Object.assign(new Error('x'), { code: 11001 }),
    ],
    ['no code', new Error('network')],
  ])('upsertByToken: an error with %s is rethrown', async (_name, error) => {
    const model = { findOneAndUpdate: jest.fn().mockRejectedValue(error) };
    await expect(
      new MongoPushDeviceAdapter(model as never).upsertByToken(TOKEN, {
        set: SET,
        clearSubscription: true,
      }),
    ).rejects.toBe(error);
  });

  it('updateByToken: filters on the token, never upserts, and answers the plain row or null', async () => {
    const model = {
      findOneAndUpdate: jest.fn().mockResolvedValue(hydrated(ROW)),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    await expect(
      adapter.updateByToken(TOKEN, { set: SET, clearSubscription: true }),
    ).resolves.toBe(ROW);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { token: TOKEN },
      { $set: SET, $unset: { subscription: '' } },
      { returnDocument: 'after' },
    );
    model.findOneAndUpdate.mockResolvedValue(null);
    await expect(
      adapter.updateByToken(TOKEN, { set: SET, clearSubscription: false }),
    ).resolves.toBeNull();
  });

  it('deleteByTokenAndUser: deletes by the token AND the member, and reports whether a row went', async () => {
    const model = {
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    await expect(adapter.deleteByTokenAndUser(TOKEN, USER)).resolves.toBe(true);
    expect(model.deleteOne).toHaveBeenCalledWith({
      token: TOKEN,
      user_id: USER,
    });
    model.deleteOne.mockResolvedValue({ deletedCount: 0 });
    await expect(adapter.deleteByTokenAndUser(TOKEN, USER)).resolves.toBe(
      false,
    );
    model.deleteOne.mockResolvedValue({});
    await expect(adapter.deleteByTokenAndUser(TOKEN, USER)).resolves.toBe(
      false,
    );
  });

  it('the provider binds the port to this adapter', () => {
    expect(PUSH_DEVICE_PORT_PROVIDER).toEqual({
      provide: PushDevicePort,
      useClass: MongoPushDeviceAdapter,
    });
  });
});
