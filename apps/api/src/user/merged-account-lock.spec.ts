import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  MERGED_ACCOUNT_REFUSED_MESSAGE,
  NOT_MERGED,
  hasMergePointer,
  mergedAccountRefusal,
  mergedKeyOwners,
  refuseIfMerged,
} from './merged-account-lock';

/**
 * #4336 (#5199 review M2): the per-member money lock refuses a merged account.
 * The lock-site specs (withdrawals, wallet adjustments, rewards, points, quest
 * awards, freezes) pin each site; the member-merge Mongo integration spec
 * proves the race on a real replica set.
 */
describe('merged-account lock (#4336)', () => {
  it('the lock filter matches only a row with no pointer (absent or null in Mongo)', () => {
    expect(NOT_MERGED).toEqual({ merged_into_user_id: null });
  });

  it.each([
    ['absent', {}, false],
    ['null', { merged_into_user_id: null }, false],
    ['undefined', { merged_into_user_id: undefined }, false],
    ['an ObjectId', { merged_into_user_id: new Types.ObjectId() }, true],
    ['a hex string', { merged_into_user_id: '507f1f77bcf86cd799439011' }, true],
    ['a blank', { merged_into_user_id: '' }, true],
    ['a name', { merged_into_user_id: 'Alice' }, true],
    ['zero', { merged_into_user_id: 0 }, true],
    ['false', { merged_into_user_id: false }, true],
    ['an object', { merged_into_user_id: {} }, true],
  ])('a pointer that is %s reads as merged: %s', (_label, row, merged) => {
    expect(hasMergePointer(row)).toBe(merged);
  });

  it('no row reads as not merged (the caller answers its own 404)', () => {
    expect(hasMergePointer(null)).toBe(false);
    expect(hasMergePointer(undefined)).toBe(false);
  });

  it('the refusal is a 409 with a plain message and the allowlisted code (#4336 review round 3 MR3-5)', () => {
    const refusal = mergedAccountRefusal();
    expect(refusal).toBeInstanceOf(ConflictException);
    expect(refusal.getStatus()).toBe(409);
    expect(refusal.message).toBe(MERGED_ACCOUNT_REFUSED_MESSAGE);
    expect(refusal.getResponse()).toEqual({
      code: 'MEMBER_ACCOUNT_MERGED',
      message: MERGED_ACCOUNT_REFUSED_MESSAGE,
    });
  });

  describe('refuseIfMerged, after a lock that matched nothing', () => {
    const userId = new Types.ObjectId();
    const session = { id: 'session-1' } as never;

    function modelReturning(row: unknown) {
      return { findOne: jest.fn(async () => row) };
    }

    it('reads only the id and the pointer, in the lock transaction', async () => {
      const model = modelReturning(null);
      await refuseIfMerged(model as never, userId, session);
      expect(model.findOne).toHaveBeenCalledWith(
        { _id: userId },
        { _id: 1, merged_into_user_id: 1 },
        { session, lean: true },
      );
    });

    it('outside a transaction (no session), reads the same two fields lean (#4336 slice B2 L-P2)', async () => {
      const model = modelReturning({
        _id: userId,
        merged_into_user_id: new Types.ObjectId(),
      });
      await expect(refuseIfMerged(model as never, userId)).rejects.toEqual(
        new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
      );
      expect(model.findOne).toHaveBeenCalledWith(
        { _id: userId },
        { _id: 1, merged_into_user_id: 1 },
        { lean: true },
      );
    });

    it.each([
      ['an id', new Types.ObjectId()],
      ['a malformed value', 'not-an-id'],
    ])(
      'throws the merged refusal when the member holds %s',
      async (_label, pointer) => {
        const model = modelReturning({
          _id: userId,
          merged_into_user_id: pointer,
        });
        await expect(
          refuseIfMerged(model as never, userId, session),
        ).rejects.toEqual(
          new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
        );
      },
    );

    it.each([
      ['no such member', null],
      ['a member with no pointer', { _id: userId }],
      [
        'a member with a null pointer',
        { _id: userId, merged_into_user_id: null },
      ],
    ])('returns for %s, so the caller answers as before', async (_l, row) => {
      await expect(
        refuseIfMerged(modelReturning(row) as never, userId, session),
      ).resolves.toBeUndefined();
    });
  });

  describe('mergedKeyOwners, where a spent key may live after a merge (#5384, #5862 X1)', () => {
    const closed = new Types.ObjectId();
    const middle = new Types.ObjectId();
    const kept = new Types.ObjectId();
    const session = { id: 'session-1' } as never;

    function modelOf(rows: Record<string, unknown>[]) {
      return {
        findOne: jest.fn(
          async (filter: { _id: Types.ObjectId }) =>
            rows.find((row) => String(row._id) === String(filter._id)) ?? null,
        ),
      };
    }

    it.each([
      ['no such member', []],
      ['a member never merged', [{ _id: closed }]],
      ['a null pointer', [{ _id: closed, merged_into_user_id: null }]],
    ])(
      'null for %s, so the caller answers its own not found',
      async (_label, rows) => {
        await expect(
          mergedKeyOwners(modelOf(rows) as never, closed, session),
        ).resolves.toBeNull();
      },
    );

    it('the member, then each account of its chain to the kept one, read raw in the lock transaction', async () => {
      const model = modelOf([
        { _id: closed, merged_into_user_id: middle },
        { _id: middle, merged_into_user_id: kept.toHexString() },
        { _id: kept },
      ]);

      const owners = await mergedKeyOwners(model as never, closed, session);

      expect(owners?.map(String)).toEqual([closed, middle, kept].map(String));
      expect(model.findOne).toHaveBeenCalledWith(
        { _id: closed },
        { _id: 1, merged_into_user_id: 1 },
        { session, lean: true },
      );
    });

    it.each([
      ['a malformed pointer', [{ _id: closed, merged_into_user_id: '' }], 1],
      [
        'a loop',
        [
          { _id: closed, merged_into_user_id: middle },
          { _id: middle, merged_into_user_id: closed },
        ],
        2,
      ],
      ['a missing account', [{ _id: closed, merged_into_user_id: kept }], 1],
    ])(
      'a chain that cannot be followed (%s) ends where the walk stopped, never null (fail closed)',
      async (_label, rows, length) => {
        const owners = await mergedKeyOwners(
          modelOf(rows) as never,
          closed,
          session,
        );
        expect(owners).toHaveLength(length);
        expect(String(owners?.[0])).toBe(String(closed));
      },
    );
  });
});
