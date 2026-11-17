import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTopBrandMembershipAdapter } from './top-brand-membership.mongo.adapter';

/**
 * The commands `MongoTopBrandMembershipAdapter` sends (#6463 Part 6), checked
 * call for call against model stand-ins, so CI (which runs no real MongoDB)
 * still holds them. `top-brand-membership.recorded.mongo.spec.ts` replays the
 * same calls on a real server. Each write that has two steps fails in its own
 * test below.
 */

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';

const list = (...ids: string[]) =>
  ids.map((offerId) => ({ offerId, cashback: '' }));

function build() {
  const exec = jest.fn();
  const lean = jest.fn(() => ({ exec }));
  const findOne = jest.fn(() => ({ lean }));
  const updateOne = jest.fn().mockResolvedValue({ acknowledged: true });
  const execMany = jest.fn().mockResolvedValue({ acknowledged: true });
  const updateMany = jest.fn(() => ({ exec: execMany }));
  const adapter = new MongoTopBrandMembershipAdapter(
    { findOne, updateOne } as never,
    { updateMany } as never,
  );
  return { adapter, findOne, lean, exec, updateOne, updateMany, execMany };
}

const hex = (id: unknown) => (id as Types.ObjectId).toHexString();

describe('MongoTopBrandMembershipAdapter commands', () => {
  describe('findLists', () => {
    it('reads with findOne() and no filter, then lean, then exec', async () => {
      const t = build();
      t.exec.mockResolvedValue({ brands: [] });

      await t.adapter.findLists();

      expect(t.findOne).toHaveBeenCalledTimes(1);
      expect(t.findOne.mock.calls[0]).toEqual([]);
      expect(t.lean).toHaveBeenCalledTimes(1);
      expect(t.exec).toHaveBeenCalledTimes(1);
    });

    it('answers null when there is no document', async () => {
      const t = build();
      t.exec.mockResolvedValue(null);

      await expect(t.adapter.findLists()).resolves.toBeNull();
    });

    it('answers only the three lists, and only those the document holds', async () => {
      const t = build();
      t.exec.mockResolvedValue({
        _id: new Types.ObjectId(C),
        market: 'TH',
        brands: list(A),
        brandsMobile: [],
        createdAt: new Date(0),
        updatedAt: new Date(0),
        __v: 3,
      });

      const row = await t.adapter.findLists();

      expect(row).toStrictEqual({ brands: list(A), brandsMobile: [] });
    });

    it('keeps a list stored as null, which is not an absent list', async () => {
      const t = build();
      t.exec.mockResolvedValue({ brands: list(A), brandsDesktop: null });

      await expect(t.adapter.findLists()).resolves.toStrictEqual({
        brands: list(A),
        brandsDesktop: null,
      });
    });

    it('throws the store error itself and does not answer null', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.exec.mockRejectedValue(failure);

      await expect(t.adapter.findLists()).rejects.toBe(failure);
    });
  });

  describe('removeOffer', () => {
    it('sends one updateOne on {} that pulls the offer from the three lists, with no options', async () => {
      const t = build();

      await t.adapter.removeOffer(B);

      expect(t.updateOne).toHaveBeenCalledTimes(1);
      expect(t.updateOne.mock.calls[0]).toStrictEqual([
        {},
        {
          $pull: {
            brands: { offerId: B },
            brandsDesktop: { offerId: B },
            brandsMobile: { offerId: B },
          },
        },
      ]);
      expect(t.updateMany).not.toHaveBeenCalled();
    });

    it('throws the store error itself', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.updateOne.mockRejectedValue(failure);

      await expect(t.adapter.removeOffer(B)).rejects.toBe(failure);
    });
  });

  describe('replaceLists', () => {
    it('sends one updateOne on {} that sets the three lists, as an upsert', async () => {
      const t = build();
      const desktop = list(A, B);
      const mobile = list(B);

      await t.adapter.replaceLists({
        brands: desktop,
        brandsDesktop: desktop,
        brandsMobile: mobile,
      });

      expect(t.updateOne).toHaveBeenCalledTimes(1);
      expect(t.updateOne.mock.calls[0]).toStrictEqual([
        {},
        {
          $set: {
            brands: list(A, B),
            brandsDesktop: list(A, B),
            brandsMobile: list(B),
          },
        },
        { upsert: true },
      ]);
    });

    it('throws the store error itself', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.updateOne.mockRejectedValue(failure);

      await expect(
        t.adapter.replaceLists({
          brands: [],
          brandsDesktop: [],
          brandsMobile: [],
        }),
      ).rejects.toBe(failure);
    });
  });

  describe('setExtraStoreMembers', () => {
    it('with no valid id sends one updateMany that clears every flag, and awaits its exec', async () => {
      const t = build();

      await t.adapter.setExtraStoreMembers([]);

      expect(t.updateMany).toHaveBeenCalledTimes(1);
      expect(t.updateMany.mock.calls[0]).toStrictEqual([
        { extra_store: true },
        { $set: { extra_store: false } },
      ]);
      expect(t.execMany).toHaveBeenCalledTimes(1);
    });

    it('counts an invalid or blank id as no id', async () => {
      const t = build();

      await t.adapter.setExtraStoreMembers(['not-an-id', '', '   ']);

      expect(t.updateMany).toHaveBeenCalledTimes(1);
      expect(t.updateMany.mock.calls[0]).toStrictEqual([
        { extra_store: true },
        { $set: { extra_store: false } },
      ]);
    });

    it('flags the named offers on first, then the other flagged offers off, in that order', async () => {
      const t = build();
      const order: string[] = [];
      t.updateMany.mockImplementation(((filter: Record<string, unknown>) => {
        order.push('extra_store' in filter ? 'off' : 'on');
        return { exec: t.execMany };
      }) as never);

      await t.adapter.setExtraStoreMembers([` ${A} `, 'not-an-id', B]);

      expect(order).toEqual(['on', 'off']);
      const [on, off] = t.updateMany.mock.calls as unknown as [
        [{ _id: { $in: Types.ObjectId[] } }, unknown],
        [{ extra_store: boolean; _id: { $nin: Types.ObjectId[] } }, unknown],
      ];
      expect(on[0]._id.$in.map(hex)).toEqual([A, B]);
      expect(on[0]._id.$in[0]).toBeInstanceOf(Types.ObjectId);
      expect(Object.keys(on[0])).toEqual(['_id']);
      expect(on[1]).toStrictEqual({ $set: { extra_store: true } });
      expect(off[0].extra_store).toBe(true);
      expect(off[0]._id.$nin.map(hex)).toEqual([A, B]);
      expect(off[1]).toStrictEqual({ $set: { extra_store: false } });
      expect(t.execMany).toHaveBeenCalledTimes(2);
    });

    it('stops at a failed first write: the flags-off write is never sent', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.execMany.mockRejectedValueOnce(failure);

      await expect(t.adapter.setExtraStoreMembers([A])).rejects.toBe(failure);

      expect(t.updateMany).toHaveBeenCalledTimes(1);
      expect(
        (t.updateMany.mock.calls[0] as unknown as [{ _id: unknown }])[0],
      ).toHaveProperty('_id');
    });

    it('throws a failed second write after the first was sent', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.execMany.mockResolvedValueOnce({}).mockRejectedValueOnce(failure);

      await expect(t.adapter.setExtraStoreMembers([A])).rejects.toBe(failure);

      expect(t.updateMany).toHaveBeenCalledTimes(2);
    });

    it('throws a failed clear-all write', async () => {
      const t = build();
      const failure = new Error('mongo down');
      t.execMany.mockRejectedValueOnce(failure);

      await expect(t.adapter.setExtraStoreMembers([])).rejects.toBe(failure);
    });
  });

  describe('logging', () => {
    const NEST_LEVELS = [
      'log',
      'error',
      'warn',
      'debug',
      'verbose',
      'fatal',
    ] as const;
    const CONSOLE_METHODS = ['log', 'error', 'warn', 'info', 'debug'] as const;
    let spies: jest.SpyInstance[] = [];

    beforeEach(() => {
      spies = [
        ...NEST_LEVELS.map((level) =>
          jest.spyOn(Logger.prototype, level).mockImplementation(),
        ),
        ...NEST_LEVELS.map((level) =>
          jest.spyOn(Logger, level).mockImplementation(),
        ),
        ...CONSOLE_METHODS.map((method) =>
          jest.spyOn(console, method).mockImplementation(),
        ),
      ];
    });
    afterEach(() => {
      for (const spy of spies) spy.mockRestore();
    });

    it('logs nothing at any level, on success or on a store failure that names a marker', async () => {
      const t = build();
      const marker = 'MARKER-7f3a-should-never-be-logged';
      const failure = new Error(`mongo down ${marker}`);
      t.exec.mockResolvedValue({ brands: list(A) });
      await t.adapter.findLists();
      await t.adapter.removeOffer(A);
      await t.adapter.replaceLists({
        brands: list(A),
        brandsDesktop: list(A),
        brandsMobile: list(A),
      });
      await t.adapter.setExtraStoreMembers([A]);
      t.exec.mockRejectedValue(failure);
      t.updateOne.mockRejectedValue(failure);
      t.execMany.mockRejectedValue(failure);
      await expect(t.adapter.findLists()).rejects.toBe(failure);
      await expect(t.adapter.removeOffer(A)).rejects.toBe(failure);
      await expect(t.adapter.setExtraStoreMembers([A])).rejects.toBe(failure);

      const calls = spies.map((spy) => spy.mock.calls);
      expect(calls.flat()).toEqual([]);
      expect(inspect(calls, { depth: 10 })).not.toContain(marker);
    });
  });
});
