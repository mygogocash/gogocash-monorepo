import { Types } from 'mongoose';

import {
  MongoPushDeviceAdapter,
  PUSH_DEVICE_PORT_PROVIDER,
} from './push-device.mongo.adapter';
import { PushDevicePort } from './push-device.port';

/** #6400 Parts 2, 5, 10 and 13: what the push device adapter sends, checked with no database. */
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
const ID_X = new Types.ObjectId();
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

  it('listForUser: find by user_id read lean, no sort and no projection, never through exec, and the rows as read', async () => {
    const rows = [ROW, { ...ROW, _id: new Types.ObjectId() }];
    const lean = jest.fn().mockResolvedValue(rows);
    const model = { find: jest.fn().mockReturnValue({ lean }) };
    await expect(
      new MongoPushDeviceAdapter(model as never).listForUser(USER),
    ).resolves.toBe(rows);
    expect(model.find).toHaveBeenCalledTimes(1);
    expect(model.find).toHaveBeenCalledWith({ user_id: USER });
    expect(lean).toHaveBeenCalledWith();
  });

  it('deleteById: deleteOne on the row id alone, and reports whether a row went', async () => {
    const model = {
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    const id = new Types.ObjectId();
    await expect(adapter.deleteById(id)).resolves.toBe(true);
    expect(model.deleteOne).toHaveBeenCalledTimes(1);
    expect(model.deleteOne).toHaveBeenCalledWith({ _id: id });
    model.deleteOne.mockResolvedValue({ deletedCount: 0 });
    await expect(adapter.deleteById(id)).resolves.toBe(false);
    model.deleteOne.mockResolvedValue({});
    await expect(adapter.deleteById(id)).resolves.toBe(false);
  });

  it('deleteByIds: deleteMany on $in of the ids alone, and the deleted count', async () => {
    const model = {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    const ids = [new Types.ObjectId(), new Types.ObjectId()];
    await expect(adapter.deleteByIds(ids)).resolves.toBe(2);
    expect(model.deleteMany).toHaveBeenCalledTimes(1);
    expect(model.deleteMany).toHaveBeenCalledWith({ _id: { $in: ids } });
    model.deleteMany.mockResolvedValue({});
    await expect(adapter.deleteByIds(ids)).resolves.toBe(0);
  });

  it('markEndpointRefused: updateMany on the ids, web rows with no mark, setting the given time, and the modified count', async () => {
    const model = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 2 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    const ids = [new Types.ObjectId(), new Types.ObjectId()];
    const at = new Date('2026-11-16T09:00:00.000Z');
    await expect(adapter.markEndpointRefused(ids, at)).resolves.toBe(2);
    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      {
        _id: { $in: ids },
        transport: 'web',
        endpoint_refused_at: { $exists: false },
      },
      { $set: { endpoint_refused_at: at } },
    );
    model.updateMany.mockResolvedValue({});
    await expect(adapter.markEndpointRefused(ids, at)).resolves.toBe(0);
  });

  it('the Part 13 writes: an id that is missing or not an id never reaches the store', async () => {
    // The store answers "rows went" so that a call let through shows.
    const model = {
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 9 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 9 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    const at = new Date('2026-11-16T09:00:00.000Z');
    for (const bad of [undefined, null, '', 'not-an-id', 12, {}]) {
      await expect(adapter.deleteById(bad as never)).resolves.toBe(false);
    }
    for (const bad of [
      undefined,
      null,
      [],
      [undefined],
      [null],
      ['not-an-id', {}],
      'abc',
    ]) {
      await expect(adapter.deleteByIds(bad as never)).resolves.toBe(0);
      await expect(adapter.markEndpointRefused(bad as never, at)).resolves.toBe(
        0,
      );
    }
    expect(model.deleteOne).not.toHaveBeenCalled();
    expect(model.deleteMany).not.toHaveBeenCalled();
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('the Part 13 writes: a list with a real id beside a missing one acts on the real id alone', async () => {
    const model = {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const adapter = new MongoPushDeviceAdapter(model as never);
    const at = new Date('2026-11-16T09:00:00.000Z');
    const real = new Types.ObjectId();
    const mixed = [undefined, real, null] as never;
    await expect(adapter.deleteByIds(mixed)).resolves.toBe(1);
    expect(model.deleteMany).toHaveBeenCalledWith({ _id: { $in: [real] } });
    await expect(adapter.markEndpointRefused(mixed, at)).resolves.toBe(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      {
        _id: { $in: [real] },
        transport: 'web',
        endpoint_refused_at: { $exists: false },
      },
      { $set: { endpoint_refused_at: at } },
    );
  });

  it('lets a store failure out of the Part 13 methods', async () => {
    const failure = new Error('store down');
    const boom = jest.fn().mockRejectedValue(failure);
    const adapter = new MongoPushDeviceAdapter({
      find: jest.fn(() => ({ lean: boom })),
      deleteOne: boom,
      deleteMany: boom,
      updateMany: boom,
    } as never);
    await expect(adapter.listForUser(USER)).rejects.toBe(failure);
    await expect(adapter.deleteById(ID_X)).rejects.toBe(failure);
    await expect(adapter.deleteByIds([ID_X])).rejects.toBe(failure);
    await expect(adapter.markEndpointRefused([ID_X], new Date())).rejects.toBe(
      failure,
    );
  });

  it('the provider binds the port to this adapter', () => {
    const provider = PUSH_DEVICE_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(PushDevicePort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoPushDeviceAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});
