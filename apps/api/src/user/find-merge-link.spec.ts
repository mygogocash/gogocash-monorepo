import 'reflect-metadata';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

jest.mock('src/auth/firebase-admin.provider', () => ({
  __esModule: true,
  getAdminAuth: jest.fn(() => ({})),
  getSecondaryAdminAuth: jest.fn(() => null),
  verifyFirebaseIdToken: jest.fn(),
  verifyFirebaseIdTokenWithProject: jest.fn(),
}));

import { AuthService } from 'src/auth/auth.service';
import { UserSchema } from './schemas/user.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserService } from './user.service';

/**
 * #4336 review round 2 (R2-2): the REAL `UserService.findMergeLink`, the one
 * raw read under every sign-in, refresh and hand-off forwarding decision
 * (review round 1 F2). Every auth spec stubs it, so this pins the method
 * itself against a model that answers as Mongoose does: a full document,
 * which drops a pointer it cannot cast, unless the read asks for `lean`.
 */
const HydratingUserModel = mongoose.model('FindMergeLinkSpecUser', UserSchema);

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function userModelOver(rows: Row[]) {
  const byId = (id: unknown) =>
    rows.find((row) => String(row._id) === String(id)) ?? null;
  /** A query that settles raw only when asked for `lean`. */
  const query = (row: Row | null, lean: boolean) => {
    const settle = (asLean: boolean) =>
      Promise.resolve(
        row === null
          ? null
          : asLean
            ? { ...row }
            : HydratingUserModel.hydrate(row),
      );
    return {
      lean: () => ({
        exec: () => settle(true),
        then: (a: never, b: never) => settle(true).then(a, b),
      }),
      exec: () => settle(lean),
      then: (onFulfilled: never, onRejected: never) =>
        settle(lean).then(onFulfilled, onRejected),
    };
  };
  return {
    findById: jest.fn(
      (id: unknown, _projection?: unknown, options?: { lean?: unknown }) =>
        query(byId(id), options?.lean === true),
    ),
    findOne: jest.fn((filter: { _id?: unknown }) =>
      query(byId(filter._id), false),
    ),
  };
}

/**
 * A UserService with only its user model wired, and the account port over
 * that model (#6399 Part 7a): refresh reads the member through `findOne`,
 * which calls the port only.
 */
function userServiceOver(rows: Row[]): UserService {
  const service = Object.create(UserService.prototype) as UserService;
  const userModel = userModelOver(rows);
  Object.assign(service as object, {
    userModel,
    userAccountPort: new MongoUserAccountAdapter(userModel as never),
  });
  return service;
}

describe('UserService.findMergeLink (#4336 review round 2 R2-2)', () => {
  it.each([
    ['a name', 'Somchai'],
    ['a blank', ''],
    ['a number', 42],
    ['an object', { not: 'an id' }],
  ])(
    'given a stored pointer that is %s > then it comes back exactly as stored (a full document would have dropped it)',
    async (_label, pointer) => {
      const row: Row = {
        _id: new Types.ObjectId(),
        merged_into_user_id: pointer,
      };
      expect(
        (HydratingUserModel.hydrate(row) as unknown as Record<string, unknown>)
          .merged_into_user_id,
      ).toBeUndefined();

      const link = await userServiceOver([row]).findMergeLink(row._id);

      expect(link?.merged_into_user_id).toEqual(pointer);
    },
  );

  it('given an ObjectId pointer > then that id', async () => {
    const kept = new Types.ObjectId();
    const row: Row = { _id: new Types.ObjectId(), merged_into_user_id: kept };

    const link = await userServiceOver([row]).findMergeLink(row._id);

    expect(String(link?._id)).toBe(row._id.toHexString());
    expect(String(link?.merged_into_user_id)).toBe(kept.toHexString());
  });

  it('given a never-merged account > then its row, with no pointer', async () => {
    const row: Row = { _id: new Types.ObjectId() };

    const link = await userServiceOver([row]).findMergeLink(
      row._id.toHexString(),
    );

    expect(String(link?._id)).toBe(row._id.toHexString());
    expect(link?.merged_into_user_id).toBeUndefined();
  });

  it('given no such account > then null', async () => {
    await expect(
      userServiceOver([]).findMergeLink(new Types.ObjectId()),
    ).resolves.toBeNull();
  });

  it('given a value that is not an id > then null, and nothing is read', async () => {
    const service = userServiceOver([]);

    await expect(service.findMergeLink('not-an-id')).resolves.toBeNull();
    expect(
      (service as unknown as { userModel: { findById: jest.Mock } }).userModel
        .findById,
    ).not.toHaveBeenCalled();
  });
});

describe('refresh through the real UserService.findMergeLink (#4336 review round 2 R2-2)', () => {
  function authOver(rows: Row[]) {
    const jwtService = {
      sign: jest.fn(
        (payload: Record<string, unknown>) => `jwt.${String(payload.userId)}`,
      ),
      verify: jest.fn(),
    };
    const unused = {} as never;
    const service = new AuthService(
      { get: jest.fn(() => undefined) } as never,
      userServiceOver(rows),
      jwtService as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
    );
    return { service, jwtService };
  }

  it('given a never-merged member > then the refresh rotates (the raw read finds the row)', async () => {
    const live: Row = {
      _id: new Types.ObjectId(),
      disabled: false,
      session_version: 0,
    };
    const h = authOver([live]);
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: live._id.toHexString(),
      session_version: 0,
    });

    const result = await h.service.refreshSession('refresh-token');

    expect(result.userId).toBe(live._id.toHexString());
  });

  it('given a closed account whose pointer is malformed > then the refresh is refused', async () => {
    const closed: Row = {
      _id: new Types.ObjectId(),
      disabled: false,
      session_version: 0,
      merged_into_user_id: 'Somchai',
    };
    const h = authOver([closed]);
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: closed._id.toHexString(),
      session_version: 0,
    });
    const warns = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const error = await h.service.refreshSession('refresh-token').then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
    warns.mockRestore();
  });
});
