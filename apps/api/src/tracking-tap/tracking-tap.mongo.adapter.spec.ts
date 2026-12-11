import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import type { NewTrackingTap } from './tracking-tap.port';

/**
 * #6398 Part 1: the exact command each port method sends. A model stand-in
 * records the filter, the update, the options and the chain of query steps
 * (sort, select, time limit, lean), so a dropped filter key, a changed sort or
 * a lost time limit fails here even where the recorded suite, which keeps no
 * sort and no time limit, cannot see it. The real-MongoDB behaviour is the
 * contract's (`tracking-tap.port.contract.mongo.spec.ts`).
 */
const MEMBER = new Types.ObjectId('64b000000000000000000001');
const TAP = new Types.ObjectId('65f000000000000000000a01');
const SINCE = new Date('2026-11-15T04:30:00.000Z');
const WINDOW = {
  userId: MEMBER,
  offerId: 4242,
  partner: 'involve',
  flow: 'affiliate_tracking_link' as const,
  since: SINCE,
};

type Step = [string, unknown[]];

/** A query whose steps are recorded; awaiting it answers `answer`. */
function query(answer: unknown) {
  const steps: Step[] = [];
  const chain: Record<string, jest.Mock> = {};
  for (const name of ['sort', 'select', 'maxTimeMS']) {
    chain[name] = jest.fn((...args: unknown[]) => {
      steps.push([name, args]);
      return chain;
    });
  }
  chain.lean = jest.fn((...args: unknown[]) => {
    steps.push(['lean', args]);
    return Promise.resolve(answer);
  });
  return { chain, steps };
}

/** The tap-log tests never touch the offer model. */
const adapterOf = (tapModel: never) =>
  new MongoTrackingTapAdapter(tapModel, {} as never);

describe('MongoTrackingTapAdapter (#6398)', () => {
  it('recordTap sends the row to create, as given', async () => {
    const create = jest.fn().mockResolvedValue({});
    const row: NewTrackingTap = {
      _id: TAP,
      occurred_at: SINCE,
      flow: 'sponsor_go',
      partner: 'involve',
      result: 'success',
      expires_at: SINCE,
      user_id: MEMBER,
    };
    await adapterOf({ create } as never).recordTap(row);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toHaveLength(1);
    expect(create.mock.calls[0][0]).toBe(row);
  });

  it('latestSuccessfulTapId filters on member, offer, partner, flow, success and the window, newest first, id only, under 500 ms', async () => {
    const { chain, steps } = query({ _id: TAP });
    const findOne = jest.fn(() => chain);
    const answer = await adapterOf({
      findOne,
    } as never).latestSuccessfulTapId(WINDOW);
    expect(answer).toBe(TAP);
    expect(findOne).toHaveBeenCalledWith({
      user_id: MEMBER,
      offer_id: 4242,
      partner: 'involve',
      flow: 'affiliate_tracking_link',
      result: 'success',
      occurred_at: { $gte: SINCE },
    });
    expect(steps).toEqual([
      ['sort', [{ occurred_at: -1 }]],
      ['select', ['_id']],
      ['maxTimeMS', [500]],
      ['lean', []],
    ]);
  });

  it('latestSuccessfulTapId answers null when no row matches', async () => {
    const { chain } = query(null);
    await expect(
      adapterOf({
        findOne: () => chain,
      } as never).latestSuccessfulTapId(WINDOW),
    ).resolves.toBeNull();
  });

  it('latestTapResult filters on member, offer, partner, flow and the window with no result, newest first, result only, under 500 ms', async () => {
    const { chain, steps } = query({ result: 'failure' });
    const findOne = jest.fn(() => chain);
    const answer = await adapterOf({
      findOne,
    } as never).latestTapResult(WINDOW);
    expect(answer).toBe('failure');
    expect(findOne).toHaveBeenCalledWith({
      user_id: MEMBER,
      offer_id: 4242,
      partner: 'involve',
      flow: 'affiliate_tracking_link',
      occurred_at: { $gte: SINCE },
    });
    expect(steps).toEqual([
      ['sort', [{ occurred_at: -1 }]],
      ['select', ['result']],
      ['maxTimeMS', [500]],
      ['lean', []],
    ]);
  });

  it('latestTapResult answers null when no row matches', async () => {
    const { chain } = query(null);
    await expect(
      adapterOf({
        findOne: () => chain,
      } as never).latestTapResult(WINDOW),
    ).resolves.toBeNull();
  });

  it('findTapForLink reads one tap by id, the snapshot fields only, under 500 ms', async () => {
    const row = { _id: TAP, result: 'success' };
    const { chain, steps } = query(row);
    const findById = jest.fn(() => chain);
    const answer = await adapterOf({
      findById,
    } as never).findTapForLink(TAP.toHexString());
    expect(answer).toBe(row);
    expect(findById).toHaveBeenCalledWith(TAP.toHexString());
    expect(steps).toEqual([
      [
        'select',
        [
          '_id occurred_at partner flow result user_id client_platform client_version',
        ],
      ],
      ['maxTimeMS', [500]],
      ['lean', []],
    ]);
  });

  it('findRetentionState reads the three retention fields of one tap under 500 ms and names them for the port', async () => {
    const orders = [{ key: 'k', state: 'open', at: SINCE }];
    const { chain, steps } = query({
      retention_orders: orders,
      retention_hold: true,
      retention_version: 3,
    });
    const findById = jest.fn(() => chain);
    const adapter = adapterOf({ findById } as never);
    await expect(adapter.findRetentionState(TAP)).resolves.toEqual({
      orders,
      hold: true,
      version: 3,
    });
    expect(findById).toHaveBeenCalledWith(TAP);
    expect(steps).toEqual([
      ['select', ['retention_orders retention_hold retention_version']],
      ['maxTimeMS', [500]],
      ['lean', []],
    ]);
  });

  it('findRetentionState answers null for a missing row', async () => {
    const { chain } = query(null);
    await expect(
      adapterOf({
        findById: () => chain,
      } as never).findRetentionState(TAP),
    ).resolves.toBeNull();
  });

  describe('replaceRetention', () => {
    const orders = [{ key: 'k', state: 'open' as const, at: SINCE }];
    const expiresAt = new Date('2027-02-13T05:00:00.000Z');
    const run = async (
      write: Parameters<MongoTrackingTapAdapter['replaceRetention']>[0],
      result: unknown = { matchedCount: 1 },
    ) => {
      const updateOne = jest.fn().mockResolvedValue(result);
      const answer = await adapterOf({
        updateOne,
      } as never).replaceRetention(write);
      return { updateOne, answer };
    };

    it('with no version and no deadline: matches a row with no version, sets the orders, unsets the deadline, bumps the version', async () => {
      const { updateOne, answer } = await run({
        tapId: TAP,
        version: undefined,
        orders,
        hold: false,
        expiresAt: null,
      });
      expect(answer).toBe('written');
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne.mock.calls[0]).toEqual([
        {
          _id: TAP,
          retention_version: { $exists: false },
          retention_hold: { $ne: true },
        },
        {
          $set: { retention_orders: orders },
          $unset: { expires_at: 1 },
          $inc: { retention_version: 1 },
        },
      ]);
    });

    it('with a version and a deadline: matches that version and sets the deadline, with no unset', async () => {
      const { updateOne } = await run({
        tapId: TAP,
        version: 3,
        orders,
        hold: false,
        expiresAt,
      });
      expect(updateOne.mock.calls[0]).toEqual([
        {
          _id: TAP,
          retention_version: 3,
          retention_hold: { $ne: true },
        },
        {
          $set: { retention_orders: orders, expires_at: expiresAt },
          $inc: { retention_version: 1 },
        },
      ]);
      expect(updateOne.mock.calls[0][1]).not.toHaveProperty('$unset');
    });

    it('version 0 is a version, not a missing one', async () => {
      const { updateOne } = await run({
        tapId: TAP,
        version: 0,
        orders,
        hold: false,
        expiresAt: null,
      });
      expect(updateOne.mock.calls[0][0]).toEqual({
        _id: TAP,
        retention_version: 0,
        retention_hold: { $ne: true },
      });
    });

    it('with the hold flag: also sets retention_hold to true', async () => {
      const { updateOne } = await run({
        tapId: TAP,
        version: 1,
        orders,
        hold: true,
        expiresAt: null,
      });
      expect(updateOne.mock.calls[0][1]).toEqual({
        $set: { retention_orders: orders, retention_hold: true },
        $unset: { expires_at: 1 },
        $inc: { retention_version: 1 },
      });
    });

    it('answers stale only when no row matched', async () => {
      const write = {
        tapId: TAP,
        version: 1,
        orders,
        hold: false,
        expiresAt: null,
      };
      expect((await run(write, { matchedCount: 0 })).answer).toBe('stale');
      expect((await run(write, { matchedCount: 1 })).answer).toBe('written');
      expect((await run(write, {})).answer).toBe('written');
    });
  });

  it('holdTap sets the hold flag and unsets the deadline on one row, with no options', async () => {
    const updateOne = jest.fn().mockResolvedValue({});
    await adapterOf({ updateOne } as never).holdTap(TAP);
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0]).toEqual([
      { _id: TAP },
      { $set: { retention_hold: true }, $unset: { expires_at: 1 } },
    ]);
  });

  it("listForMember reads the member's rows oldest first", async () => {
    const rows = [{ flow: 'a' }, { flow: 'b' }];
    const { chain, steps } = query(rows);
    const find = jest.fn(() => chain);
    await expect(
      adapterOf({ find } as never).listForMember(MEMBER),
    ).resolves.toBe(rows);
    expect(find).toHaveBeenCalledWith({ user_id: MEMBER });
    expect(steps).toEqual([
      ['sort', [{ occurred_at: 1 }]],
      ['lean', []],
    ]);
  });

  it('deleteAllForMember deletes by member alone and answers the deleted count, 0 when the driver gives none', async () => {
    const deleteMany = jest
      .fn()
      .mockResolvedValueOnce({ deletedCount: 4 })
      .mockResolvedValueOnce({});
    const adapter = adapterOf({ deleteMany } as never);
    await expect(adapter.deleteAllForMember(MEMBER)).resolves.toBe(4);
    await expect(adapter.deleteAllForMember(MEMBER)).resolves.toBe(0);
    expect(deleteMany.mock.calls[0]).toEqual([{ user_id: MEMBER }]);
  });

  it('readOfferCountries sends the source filter, the projection and the time limit, and answers countries_iso as stored', async () => {
    const lean = jest.fn().mockResolvedValue({ countries_iso: ['TH', 7] });
    const maxTimeMS = jest.fn(() => ({ lean }));
    const select = jest.fn(() => ({ maxTimeMS }));
    const findOne = jest.fn(() => ({ select }));
    const adapter = new MongoTrackingTapAdapter(
      {} as never,
      {
        findOne,
      } as never,
    );

    expect(await adapter.readOfferCountries('involve', 4242)).toEqual([
      'TH',
      7,
    ]);
    expect(findOne).toHaveBeenCalledWith({
      $or: [{ source: 'involve' }, { source: { $exists: false } }],
      offer_id: 4242,
    });
    expect(select).toHaveBeenCalledWith('countries_iso');
    expect(maxTimeMS).toHaveBeenCalledWith(1500);

    await adapter.readOfferCountries('sponsor', 7);
    expect(findOne).toHaveBeenLastCalledWith({
      source: 'sponsor',
      offer_id: 7,
    });
  });

  describe('NoSQL input guards (#160)', () => {
    const protoPayload = () => JSON.parse('{"__proto__":{"polluted":true}}');

    it('latestTapResult and latestSuccessfulTapId reject operator/non-primitive window inputs before querying tapModel', async () => {
      const findOne = jest.fn();
      const adapter = adapterOf({ findOne } as never);

      const badWindows = [
        { ...WINDOW, userId: { $ne: null } },
        { ...WINDOW, userId: protoPayload() },
        { ...WINDOW, offerId: { $gt: 0 } },
        { ...WINDOW, offerId: '4242' },
        { ...WINDOW, offerId: Number.NaN },
        { ...WINDOW, partner: { $ne: '' } },
        { ...WINDOW, partner: '   ' },
        { ...WINDOW, flow: { $regex: '.*' } },
        { ...WINDOW, flow: protoPayload() },
        { ...WINDOW, flow: 'not_a_known_flow' },
        { ...WINDOW, since: '2026-11-15T04:30:00.000Z' },
        { ...WINDOW, since: new Date('invalid') },
      ];

      for (const bad of badWindows) {
        await expect(adapter.latestTapResult(bad as never)).rejects.toThrow(
          BadRequestException,
        );
        await expect(
          adapter.latestSuccessfulTapId(bad as never),
        ).rejects.toThrow(BadRequestException);
      }
      expect(findOne).not.toHaveBeenCalled();
    });

    it('readOfferCountries rejects operator/non-primitive inputs before querying offerModel', async () => {
      const findOne = jest.fn();
      const adapter = new MongoTrackingTapAdapter(
        {} as never,
        { findOne } as never,
      );

      await expect(
        adapter.readOfferCountries({ $ne: '' } as never, 4242),
      ).rejects.toThrow(BadRequestException);
      await expect(adapter.readOfferCountries('   ', 4242)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        adapter.readOfferCountries('involve', { $gt: 0 } as never),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.readOfferCountries('involve', '4242' as never),
      ).rejects.toThrow(BadRequestException);
      expect(findOne).not.toHaveBeenCalled();
    });

    it('findTapForLink, findRetentionState, holdTap, listForMember, deleteAllForMember, and replaceRetention reject invalid/operator inputs before querying Mongoose', async () => {
      const findById = jest.fn();
      const find = jest.fn();
      const deleteMany = jest.fn();
      const updateOne = jest.fn();
      const adapter = adapterOf({
        findById,
        find,
        deleteMany,
        updateOne,
      } as never);

      await expect(
        adapter.findTapForLink({ $ne: '' } as never),
      ).rejects.toThrow(BadRequestException);
      await expect(adapter.findTapForLink('not-an-oid')).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        adapter.findRetentionState({ $ne: null } as never),
      ).rejects.toThrow(BadRequestException);
      await expect(adapter.holdTap({ $ne: null } as never)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        adapter.listForMember({ $ne: null } as never),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.deleteAllForMember(protoPayload() as never),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.replaceRetention({
          tapId: TAP,
          version: { $gt: -1 } as never,
          orders: [],
          hold: false,
          expiresAt: null,
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.replaceRetention({
          tapId: TAP,
          version: 1,
          orders: [{ key: { $ne: '' }, state: 'open', at: SINCE }] as never,
          hold: false,
          expiresAt: null,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(findById).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
      expect(updateOne).not.toHaveBeenCalled();
    });
  });
});
