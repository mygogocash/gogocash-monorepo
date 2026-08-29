import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { UserAdmin } from './schemas/user-admin.schema';
import { UserAdminService } from './user-admin-service';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
} from '../session/admin-session.service';

const actor = { id: 'admin-1', label: 'owner@gogocash.co' };

describe('UserAdminService activity provenance', () => {
  const append = jest.fn().mockResolvedValue(undefined);
  const create = jest.fn();
  const service = new UserAdminService(
    { create } as never,
    {} as never,
    { append } as never,
  );

  beforeEach(() => {
    create.mockReset();
    append.mockClear();
  });

  it('registers an admin, then records the verified operator', async () => {
    create.mockResolvedValue({
      _id: 'new-admin',
      email: 'new@gogocash.co',
      username: 'new-admin',
      role: 'viewer',
    });

    await service.register(
      {
        email: 'new@gogocash.co',
        username: 'new-admin',
        password: 'secret-pass',
      },
      actor,
    );

    const persisted = create.mock.calls[0][0];
    expect(await bcrypt.compare('secret-pass', persisted.password)).toBe(true);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'admin_user.created',
        entity_id: 'new-admin',
      }),
    );
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(
      append.mock.invocationCallOrder[0],
    );
  });
});

describe('UserAdminService own-profile updates', () => {
  const actor = { id: '507f1f77bcf86cd799439011', label: 'owner@gogocash.co' };

  it('updateOwnProfile > given a display name > then it writes username only and records the previous name', async () => {
    const previous = {
      _id: actor.id,
      email: 'owner@gogocash.co',
      username: 'owner',
      role: 'superadmin',
    };
    const updated = {
      ...previous,
      username: 'Kunanon',
      toObject: () => ({
        _id: actor.id,
        email: 'owner@gogocash.co',
        username: 'Kunanon',
        role: 'superadmin',
      }),
    };
    const append = jest.fn().mockResolvedValue(undefined);
    const findById = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(previous),
    });
    const findByIdAndUpdate = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(updated),
    });
    const service = new UserAdminService(
      { findById, findByIdAndUpdate } as never,
      {} as never,
      { append } as never,
    );

    const result = await service.updateOwnProfile(
      actor.id,
      '  Kunanon  ',
      actor,
    );

    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      actor.id,
      { $set: { username: 'Kunanon' } },
      { returnDocument: 'after' },
    );
    expect(result).toEqual(
      expect.objectContaining({
        username: 'Kunanon',
        email: 'owner@gogocash.co',
      }),
    );
    expect(result).not.toHaveProperty('password');
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.profile_updated',
        metadata: expect.objectContaining({
          previous_username: 'owner',
          username: 'Kunanon',
        }),
      }),
    );
  });

  it('changeOwnPassword > given the wrong current password > then it refuses without writing', async () => {
    const password = await bcrypt.hash('old-secret', 4);
    const exec = jest.fn().mockResolvedValue({
      _id: actor.id,
      email: 'owner@gogocash.co',
      password,
    });
    const updateOne = jest.fn();
    const service = new UserAdminService(
      {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ exec }),
        }),
        updateOne,
      } as never,
      {} as never,
      { append: jest.fn() } as never,
    );

    await expect(
      service.changeOwnPassword(actor.id, 'nope', 'new-secret-1', actor),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('changeOwnPassword > given the current password > then it hashes, bumps session_version, and does not log the secret', async () => {
    const password = await bcrypt.hash('old-secret', 4);
    const append = jest.fn().mockResolvedValue(undefined);
    const exec = jest.fn().mockResolvedValue({
      _id: actor.id,
      email: 'owner@gogocash.co',
      password,
    });
    const updateOne = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });
    const service = new UserAdminService(
      {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ exec }),
        }),
        updateOne,
      } as never,
      {} as never,
      { append } as never,
    );

    const result = await service.changeOwnPassword(
      actor.id,
      'old-secret',
      'new-secret-1',
      actor,
    );

    const patch = updateOne.mock.calls[0][1] as {
      $set: { password: string };
      $inc: { session_version: number };
    };
    expect(patch.$inc.session_version).toBe(1);
    expect(await bcrypt.compare('new-secret-1', patch.$set.password)).toBe(
      true,
    );
    expect(JSON.stringify(append.mock.calls)).not.toContain('old-secret');
    expect(JSON.stringify(append.mock.calls)).not.toContain('new-secret-1');
    expect(result.message).toMatch(/sign in again/i);
  });
});

describe('UserAdminService remember-me session length', () => {
  const PASSWORD = 'secret-pass';
  const buildLoginService = async () => {
    const password = await bcrypt.hash(PASSWORD, 4);
    const admin = {
      _id: '507f1f77bcf86cd799439011',
      email: 'owner@gogocash.co',
      username: 'owner',
      password,
      role: 'superadmin',
      session_version: 0,
      toObject: () => ({
        _id: '507f1f77bcf86cd799439011',
        email: 'owner@gogocash.co',
        username: 'owner',
        role: 'superadmin',
        session_version: 0,
      }),
    };
    const exec = jest.fn().mockResolvedValue(admin);
    const findOne = jest
      .fn()
      .mockReturnValue({ select: jest.fn().mockReturnValue({ exec }) });
    const sign = jest.fn().mockReturnValue('signed-token');
    const service = new UserAdminService(
      { findOne } as never,
      { sign } as never,
      { append: jest.fn() } as never,
    );
    return { service, sign };
  };

  it('login > given rememberMe true > then signs a 30-day token', async () => {
    const { service, sign } = await buildLoginService();
    await service.login({
      email: 'owner@gogocash.co',
      password: PASSWORD,
      rememberMe: true,
    });
    expect(sign).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ expiresIn: '30d' }),
    );
  });

  it('login > given rememberMe false/absent > then signs a 7-day token', async () => {
    const { service, sign } = await buildLoginService();
    await service.login({ email: 'owner@gogocash.co', password: PASSWORD });
    expect(sign).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ expiresIn: '7d' }),
    );
  });
});

describe('UserAdminService credential generations', () => {
  it('embeds the current session version and never returns the password hash', async () => {
    const password = await bcrypt.hash('secret-pass', 4);
    const admin = {
      _id: '507f1f77bcf86cd799439011',
      email: 'owner@gogocash.co',
      username: 'owner',
      password,
      role: 'superadmin',
      session_version: 7,
      toObject: () => ({
        _id: '507f1f77bcf86cd799439011',
        email: 'owner@gogocash.co',
        username: 'owner',
        password,
        role: 'superadmin',
        session_version: 7,
      }),
    };
    const exec = jest.fn().mockResolvedValue(admin);
    const select = jest.fn().mockReturnValue({ exec });
    const findOne = jest.fn().mockReturnValue({ select });
    const sign = jest.fn().mockReturnValue('signed-token');
    const service = new UserAdminService(
      { findOne } as never,
      { sign } as never,
      { append: jest.fn() } as never,
    );

    const result = await service.login({
      email: 'owner@gogocash.co',
      password: 'secret-pass',
    });

    expect(findOne).toHaveBeenCalledWith({
      email: { $eq: 'owner@gogocash.co' },
    });
    expect(select).toHaveBeenCalledWith('+password');
    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: admin._id,
        role: 'superadmin',
        session_version: 7,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: ADMIN_WEB_SESSION_CHANNEL,
      }),
      expect.any(Object),
    );
    expect(result).toEqual(
      expect.objectContaining({ token: 'signed-token', session_version: 7 }),
    );
    expect(result).not.toHaveProperty('password');
  });

  it('maps a legacy admin without a session version to generation zero', async () => {
    const password = await bcrypt.hash('secret-pass', 4);
    const admin = {
      _id: '507f1f77bcf86cd799439011',
      email: 'legacy@gogocash.co',
      username: 'legacy',
      password,
      role: 'viewer',
    };
    const exec = jest.fn().mockResolvedValue(admin);
    const findOne = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ exec }),
    });
    const sign = jest.fn().mockReturnValue('signed-token');
    const service = new UserAdminService(
      { findOne } as never,
      { sign } as never,
      { append: jest.fn() } as never,
    );

    await service.login({
      email: 'legacy@gogocash.co',
      password: 'secret-pass',
    });

    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({ session_version: 0 }),
      expect.any(Object),
    );
  });
});

/**
 * UserAdminService.login against a fake model that emulates Mongo filter
 * matching on an in-memory fixture, so these tests pin login BEHAVIOUR
 * (which identifiers can authenticate) rather than the query shape.
 *
 * Why the username case matters (#374): usernames are NOT unique
 * (user-admin.schema.ts only has unique on email, and the invite flow
 * derives usernames from email local-parts), so authenticating by username
 * can resolve to the wrong account. Login must match on email only.
 */
describe('UserAdminService login identity', () => {
  const PASSWORD = 'correct horse battery staple';
  const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

  const storedAdmin = {
    _id: 'admin-1',
    email: 'owner@gogocash.co',
    // Email-shaped username that differs from the account's own email —
    // free-form usernames allow this today (RegisterAdminDto/@IsString).
    username: 'someone-else@gogocash.co',
    role: 'approver',
    password: PASSWORD_HASH,
  };

  const buildService = () => {
    const matches = (filter: Record<string, unknown>): boolean => {
      const or = (filter as { $or?: Record<string, unknown>[] }).$or;
      if (Array.isArray(or)) {
        return or.some(matches);
      }
      return Object.entries(filter).every(([key, expected]) => {
        const actual = (storedAdmin as Record<string, unknown>)[key];
        if (
          expected !== null &&
          typeof expected === 'object' &&
          '$eq' in (expected as Record<string, unknown>)
        ) {
          return actual === (expected as { $eq: unknown }).$eq;
        }
        return actual === expected;
      });
    };
    const doc = {
      ...storedAdmin,
      toObject: () => ({ ...storedAdmin }),
    };
    const model = {
      findOne: jest.fn((filter: Record<string, unknown>) => ({
        select: () => ({
          exec: () => Promise.resolve(matches(filter) ? { ...doc } : null),
        }),
      })),
    } as unknown as Model<UserAdmin>;
    const jwtService = {
      sign: jest.fn().mockReturnValue('signed-token'),
    } as unknown as JwtService;
    return new UserAdminService(model, jwtService, {
      append: jest.fn(),
    } as never);
  };

  it('login > given the account email and a valid password > then returns the account with a token', async () => {
    const service = buildService();

    const result = await service.login({
      email: storedAdmin.email,
      password: PASSWORD,
    });

    expect(result.token).toBe('signed-token');
    expect(result.email).toBe(storedAdmin.email);
    expect(result).toEqual(
      expect.objectContaining({
        scope: { kind: 'hq' },
        countrySet: 'all',
        permissions: expect.arrayContaining(['brands:manage', 'legal:view']),
      }),
    );
  });

  it('login > given an identifier matching only the username of an account > then rejects with the generic invalid-credentials error', async () => {
    const service = buildService();

    await expect(
      service.login({ email: storedAdmin.username, password: PASSWORD }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('login > given an unknown email > then rejects with the generic invalid-credentials error', async () => {
    const service = buildService();

    await expect(
      service.login({ email: 'nobody@gogocash.co', password: PASSWORD }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
