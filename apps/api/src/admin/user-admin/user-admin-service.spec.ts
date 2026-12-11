import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { UserAdmin } from './schemas/user-admin.schema';
import { UserAdminService } from './user-admin-service';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
} from '../session/admin-session.service';
import { isWithinBcryptPasswordBytes } from '../dto/admin-auth.dto';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  AdminLoginLockedException,
  AdminLoginLockout,
} from './admin-login-lockout';
import { MongoAdminLoginLockoutAdapter } from './admin-login-lockout.mongo.adapter';
import { MongoAdminAccountsAdapter } from './admin-accounts.mongo.adapter';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

const actor = { id: 'admin-1', label: 'owner@gogocash.co' };

describe('UserAdminService activity provenance', () => {
  const append = jest.fn().mockResolvedValue(undefined);
  const create = jest.fn();
  const service = new UserAdminService(
    new MongoAdminAccountsAdapter({ create } as never),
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

  // A stored account with no scope reads as HQ, so register has to say which
  // scope it gives and who may give it. The DTO carries no scope, so the
  // account is HQ, and only an actor the invite path lets assign HQ may
  // create one.
  it('register > given an HQ actor > then it stores an explicit HQ scope', async () => {
    create.mockResolvedValue({ _id: 'new-admin', email: 'new@gogocash.co' });

    await service.register(
      {
        email: 'new@gogocash.co',
        username: 'new-admin',
        password: 'secret-pass',
      },
      actor,
      HQ_ACCESS,
    );

    expect(create.mock.calls[0][0]).toEqual(
      expect.objectContaining({ scope: { kind: 'hq' } }),
    );
  });

  it.each([
    [
      'a country-scoped',
      {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'],
      },
    ],
    [
      'a region-scoped',
      {
        scope: { kind: 'region' as const, regionIds: ['sea'] },
        countrySet: ['TH', 'VN'],
      },
    ],
  ])(
    'register > given %s actor > then it refuses with 403 and creates nothing',
    async (_label, access) => {
      create.mockResolvedValue({ _id: 'new-admin', email: 'new@gogocash.co' });

      await expect(
        service.register(
          {
            email: 'new@gogocash.co',
            username: 'new-admin',
            password: 'secret-pass',
          },
          actor,
          access,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(create).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    },
  );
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
    // #6402 Part 14: the adapter's id read selects '-password' (the same
    // command main sent, which relied on the schema's select: false).
    const previousRead = {
      select: jest.fn(() => previousRead),
      exec: jest.fn().mockResolvedValue(previous),
    };
    const findById = jest.fn().mockReturnValue(previousRead);
    const findByIdAndUpdate = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(updated),
    });
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({ findById, findByIdAndUpdate } as never),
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
      session_version: 3,
    });
    const updateOne = jest.fn();
    const startSession = jest.fn();
    const appendRequired = jest.fn();
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ exec }),
        }),
        updateOne,
      } as never),
      {} as never,
      { append: jest.fn(), appendRequiredInTx: appendRequired } as never,
      new MongoTransactionAdapter({ startSession } as never),
    );

    await expect(
      service.changeOwnPassword(actor.id, 'nope', 'new-secret-1', actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateOne).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('changeOwnPassword > given the current password > then it hashes, bumps session_version in a transaction, and does not log the secret', async () => {
    const password = await bcrypt.hash('old-secret', 4);
    const append = jest.fn();
    const recordedSessions: unknown[] = [];
    const appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    const exec = jest.fn().mockResolvedValue({
      _id: actor.id,
      email: 'owner@gogocash.co',
      password,
      session_version: 3,
    });
    const updateOne = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });
    const withTransaction = jest.fn(async (work: () => Promise<void>) =>
      work(),
    );
    const endSession = jest.fn().mockResolvedValue(undefined);
    const mongoSession = { withTransaction, endSession };
    const startSession = jest.fn().mockResolvedValue(mongoSession);
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ exec }),
        }),
        updateOne,
      } as never),
      {} as never,
      { append, appendRequiredInTx: appendRequired } as never,
      new MongoTransactionAdapter({ startSession } as never),
    );

    const result = await service.changeOwnPassword(
      actor.id,
      'old-secret',
      'new-secret-1',
      actor,
    );

    expect(startSession).toHaveBeenCalledTimes(1);
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: actor.id, session_version: 3 },
      expect.objectContaining({
        $inc: { session_version: 1 },
      }),
      { session: mongoSession },
    );
    const patch = updateOne.mock.calls[0][1] as {
      $set: { password: string };
      $inc: { session_version: number };
    };
    expect(await bcrypt.compare('new-secret-1', patch.$set.password)).toBe(
      true,
    );
    expect(append).not.toHaveBeenCalled();
    expect(appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.password_changed',
        metadata: { email: 'owner@gogocash.co' },
      }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([mongoSession]);
    expect(JSON.stringify(appendRequired.mock.calls)).not.toContain(
      'old-secret',
    );
    expect(JSON.stringify(appendRequired.mock.calls)).not.toContain(
      'new-secret-1',
    );
    expect(result.message).toMatch(/sign in again/i);
  });

  it('changeOwnPassword > given a legacy admin without session_version > then it matches generation zero or missing', async () => {
    const password = await bcrypt.hash('old-secret', 4);
    const recordedSessions: unknown[] = [];
    const appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    const exec = jest.fn().mockResolvedValue({
      _id: actor.id,
      email: 'owner@gogocash.co',
      password,
    });
    const updateOne = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });
    const withTransaction = jest.fn(async (work: () => Promise<void>) =>
      work(),
    );
    const mongoSession = {
      withTransaction,
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ exec }),
        }),
        updateOne,
      } as never),
      {} as never,
      { append: jest.fn(), appendRequiredInTx: appendRequired } as never,
      new MongoTransactionAdapter({
        startSession: jest.fn().mockResolvedValue(mongoSession),
      } as never),
    );

    await service.changeOwnPassword(
      actor.id,
      'old-secret',
      'new-secret-1',
      actor,
    );

    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: actor.id,
        $or: [{ session_version: 0 }, { session_version: { $exists: false } }],
      },
      expect.any(Object),
      { session: mongoSession },
    );
  });

  it('changeOwnPassword > given a new password over 72 utf8 bytes > then it refuses without hashing', async () => {
    const thai = 'ก'.repeat(72);
    expect(Buffer.byteLength(thai, 'utf8')).toBeGreaterThan(72);
    expect(isWithinBcryptPasswordBytes(thai)).toBe(false);
    expect(isWithinBcryptPasswordBytes('a'.repeat(72))).toBe(true);

    const updateOne = jest.fn();
    const startSession = jest.fn();
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({
        findById: jest.fn(),
        updateOne,
      } as never),
      {} as never,
      { appendRequired: jest.fn() } as never,
      new MongoTransactionAdapter({ startSession } as never),
    );

    await expect(
      service.changeOwnPassword(actor.id, 'old-secret', thai, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateOne).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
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
      // A document read with '+password' keeps the hash in toObject(), which
      // is what the accounts port answers (#6402 Part 14).
      toObject: () => ({
        _id: '507f1f77bcf86cd799439011',
        email: 'owner@gogocash.co',
        username: 'owner',
        password,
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
      new MongoAdminAccountsAdapter({ findOne } as never),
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
      new MongoAdminAccountsAdapter({ findOne } as never),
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
      new MongoAdminAccountsAdapter({ findOne } as never),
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
    return new UserAdminService(
      new MongoAdminAccountsAdapter(model as never),
      jwtService,
      {
        append: jest.fn(),
      } as never,
    );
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

/**
 * FE-1: every login attempt is reserved against the account's backoff before
 * the user lookup and bcrypt, and a success clears the streak.
 */
describe('UserAdminService login backoff', () => {
  const PASSWORD = 'correct horse battery staple';
  const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
  const storedAdmin = {
    _id: 'admin-1',
    email: 'owner@gogocash.co',
    username: 'owner',
    role: 'approver',
    password: PASSWORD_HASH,
  };

  const buildService = (lockout: unknown) => {
    const findOne = jest.fn((filter: { email: { $eq: string } }) => ({
      select: () => ({
        exec: () =>
          Promise.resolve(
            filter.email.$eq === storedAdmin.email
              ? { ...storedAdmin, toObject: () => ({ ...storedAdmin }) }
              : null,
          ),
      }),
    }));
    const service = new UserAdminService(
      new MongoAdminAccountsAdapter({ findOne } as never),
      { sign: jest.fn().mockReturnValue('signed-token') } as never,
      { append: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      lockout as AdminLoginLockout,
    );
    return { service, findOne };
  };

  const mockLockout = () => ({
    reserveAttempt: jest.fn().mockResolvedValue(undefined),
    recordSuccess: jest.fn().mockResolvedValue(undefined),
  });

  it('refuses a backed-off account before looking it up or running bcrypt', async () => {
    const lockout = mockLockout();
    lockout.reserveAttempt.mockRejectedValue(new AdminLoginLockedException(60));
    const compare = jest.spyOn(bcrypt, 'compare');
    const { service, findOne } = buildService(lockout);

    await expect(
      service.login({ email: storedAdmin.email, password: PASSWORD }),
    ).rejects.toBeInstanceOf(AdminLoginLockedException);
    expect(findOne).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
    compare.mockRestore();
  });

  it('reserves the attempt for this client and clears its streak on a correct password', async () => {
    const lockout = mockLockout();
    const { service } = buildService(lockout);

    await service.login(
      { email: storedAdmin.email, password: PASSWORD },
      'fwd:203.0.113.7',
    );

    expect(lockout.reserveAttempt).toHaveBeenCalledWith(
      storedAdmin.email,
      'fwd:203.0.113.7',
    );
    expect(lockout.recordSuccess).toHaveBeenCalledWith(
      storedAdmin.email,
      'fwd:203.0.113.7',
    );
  });

  it('counts a wrong password and leaves the streak in place', async () => {
    const lockout = mockLockout();
    const { service } = buildService(lockout);

    await expect(
      service.login(
        { email: storedAdmin.email, password: 'wrong' },
        'fwd:203.0.113.7',
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(lockout.reserveAttempt).toHaveBeenCalledWith(
      storedAdmin.email,
      'fwd:203.0.113.7',
    );
    expect(lockout.recordSuccess).not.toHaveBeenCalled();
  });

  it('counts unknown emails too, so a lock never reveals which accounts exist', async () => {
    const lockout = mockLockout();
    const { service } = buildService(lockout);

    await expect(
      service.login(
        { email: 'nobody@gogocash.co', password: PASSWORD },
        'edge-unverified',
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(lockout.reserveAttempt).toHaveBeenCalledWith(
      'nobody@gogocash.co',
      'edge-unverified',
    );
  });

  it('without a client identity, all such callers share one streak (fail-closed)', async () => {
    const lockout = mockLockout();
    const { service } = buildService(lockout);

    await service.login({ email: storedAdmin.email, password: PASSWORD });

    expect(lockout.reserveAttempt).toHaveBeenCalledWith(
      storedAdmin.email,
      'unknown-client',
    );
  });

  it('backs a client off an account after repeated failures, even with the right password, but not the owner elsewhere', async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const col = {
      findOne: async ({ _id }: { _id: string }) => docs.get(_id) ?? null,
      insertOne: async (doc: { _id: string }) => {
        docs.set(doc._id, { ...doc });
      },
      updateOne: async (
        filter: { _id: string; failures: number },
        update: { $set: Record<string, unknown> },
      ) => {
        const doc = docs.get(filter._id);
        if (!doc || doc.failures !== filter.failures)
          return { matchedCount: 0 };
        docs.set(filter._id, { ...doc, ...update.$set });
        return { matchedCount: 1 };
      },
      deleteOne: async ({ _id }: { _id: string }) => {
        docs.delete(_id);
      },
    };
    const lockout = new AdminLoginLockout(
      new MongoAdminLoginLockoutAdapter({
        collection: () => col,
      } as never),
    );
    const { service } = buildService(lockout);

    for (let i = 0; i < 5; i += 1) {
      await expect(
        service.login(
          { email: storedAdmin.email, password: 'guess' },
          'edge-unverified',
        ),
      ).rejects.toThrow(UnauthorizedException);
    }
    await expect(
      service.login(
        { email: storedAdmin.email, password: PASSWORD },
        'edge-unverified',
      ),
    ).rejects.toBeInstanceOf(AdminLoginLockedException);

    // The flood came from one client; the owner signs in from their own.
    await expect(
      service.login(
        { email: storedAdmin.email, password: PASSWORD },
        'fwd:203.0.113.7',
      ),
    ).resolves.toEqual(expect.objectContaining({ token: 'signed-token' }));

    // Another account is untouched by the first one's backoff.
    await expect(
      service.login({ email: 'nobody@gogocash.co', password: 'guess' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
