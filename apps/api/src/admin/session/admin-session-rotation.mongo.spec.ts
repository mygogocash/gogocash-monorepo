import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import mongoose, { Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { MongoAdminSessionAdapter } from './admin-session.mongo.adapter';
import {
  ADMIN_REFRESH_REUSE_DETECTION_FLAG,
  ADMIN_REFRESH_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
  AdminSessionService,
} from './admin-session.service';
import {
  AdminRefreshChain,
  AdminRefreshChainSchema,
} from './schemas/admin-refresh-chain.schema';

/**
 * #5604 sweep against a REAL Mongo: an admin refresh rotates its chain with
 * one aggregation-pipeline findOneAndUpdate. The unit spec fakes that call,
 * so only real Mongoose shows that a pipeline without `updatePipeline: true`
 * throws on Mongoose 9, which the service answers as 503 "Admin sessions are
 * temporarily unavailable" on every refresh. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback server, as the other
 * *.mongo.spec.ts suites; runs in its own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const SECRET = 'test-only-admin-secret-5604-not-a-real-credential';

suite('Admin refresh rotation on a real Mongo (#5604 sweep)', () => {
  jest.setTimeout(120_000);

  const database = `admin_session_rotation_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let adminModel: mongoose.Model<UserAdmin>;
  let chainModel: mongoose.Model<AdminRefreshChain>;
  let service: AdminSessionService;
  let previousSecret: string | undefined;
  let previousFlag: string | undefined;

  beforeAll(async () => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    previousFlag = process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
    process.env.JWT_ADMIN_SECRET = SECRET;
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    adminModel = connection.model<UserAdmin>(UserAdmin.name, UserAdminSchema);
    chainModel = connection.model<AdminRefreshChain>(
      AdminRefreshChain.name,
      AdminRefreshChainSchema,
    );
    await chainModel.createIndexes();
    service = new AdminSessionService(
      new JwtService({}),
      new MongoAdminSessionAdapter(adminModel, chainModel),
    );
  });

  beforeEach(async () => {
    await adminModel.deleteMany({});
    await chainModel.deleteMany({});
  });

  afterAll(async () => {
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
    if (previousFlag === undefined)
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
    else process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = previousFlag;
    await connection?.dropDatabase();
    await connection?.close();
  });

  async function seedAdmin(name = 'ops-5604') {
    const row = await adminModel.create({
      email: `${name}@example.test`,
      password: 'hash-not-used-here',
      role: 'support',
      session_version: 0,
      username: name,
    });
    return {
      _id: row._id,
      email: row.email,
      role: row.role,
      session_version: row.session_version,
      username: row.username,
    };
  }

  async function chainRow(chainId: string) {
    return chainModel.findOne({ chain_id: chainId }).lean();
  }

  async function signIn(trackAtLogin: boolean) {
    process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = trackAtLogin
      ? 'true'
      : 'false';
    const admin = await seedAdmin();
    return service.startSession(admin, { channel: ADMIN_WEB_SESSION_CHANNEL });
  }

  async function refreshOutcome(refreshToken: string) {
    return service.refresh(refreshToken, ADMIN_WEB_SESSION_CHANNEL).then(
      () => 'rotated',
      (error: Error) => error.constructor.name,
    );
  }

  it.each([
    ['tracked at sign-in', true],
    ['adopted at the first refresh', false],
  ])(
    'a refresh of a chain %s rotates it to the new token',
    async (_label, trackAtLogin) => {
      const login = await signIn(trackAtLogin);

      const rotated = await service
        .refresh(login.refreshToken, ADMIN_WEB_SESSION_CHANNEL)
        .then(
          (tokens) => ({ tokens }),
          (error: Error) => ({ error: error.constructor.name }),
        );

      expect(rotated).toEqual({
        tokens: expect.objectContaining({ chainId: login.chainId }),
      });
      const tokens = (rotated as { tokens: { jti: string } }).tokens;
      expect(tokens.jti).not.toBe(login.jti);
      await expect(chainRow(login.chainId!)).resolves.toMatchObject({
        admin_id: expect.any(Types.ObjectId),
        current_jti: tokens.jti,
        revoked_at: null,
      });
    },
  );

  it('the rotated token refreshes again, so a session outlives one access token', async () => {
    const login = await signIn(true);
    const first = await service.refresh(
      login.refreshToken,
      ADMIN_WEB_SESSION_CHANNEL,
    );

    const second = await service.refresh(
      first.refreshToken,
      ADMIN_WEB_SESSION_CHANNEL,
    );

    await expect(chainRow(login.chainId!)).resolves.toMatchObject({
      current_jti: second.jti,
      revoked_at: null,
    });
  });

  it('a second use of an already-rotated token is refused and ends the chain', async () => {
    const login = await signIn(true);
    const rotated = await service.refresh(
      login.refreshToken,
      ADMIN_WEB_SESSION_CHANNEL,
    );

    await expect(
      service.refresh(login.refreshToken, ADMIN_WEB_SESSION_CHANNEL),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const chain = await chainRow(login.chainId!);
    expect(chain?.revoked_at).toBeInstanceOf(Date);
    // The chain is dead for its legitimate holder too.
    await expect(
      service.refresh(rotated.refreshToken, ADMIN_WEB_SESSION_CHANNEL),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  // Production has no ADMIN_REFRESH_REUSE_DETECTION_ENABLED, so every chain
  // there is adopted at its first refresh. Its adoption upsert must only
  // insert ($setOnInsert): overwriting the row would rewind or revive the
  // chain (#5604 review F5, mutant K11).
  it('on an adopted chain, a replay of the original token is refused and ends the chain', async () => {
    const login = await signIn(false);
    const rotated = await service.refresh(
      login.refreshToken,
      ADMIN_WEB_SESSION_CHANNEL,
    );

    await expect(refreshOutcome(login.refreshToken)).resolves.toBe(
      'UnauthorizedException',
    );
    const chain = await chainRow(login.chainId!);
    expect(chain?.revoked_at).toBeInstanceOf(Date);
    await expect(refreshOutcome(rotated.refreshToken)).resolves.toBe(
      'UnauthorizedException',
    );
  });

  it('on an adopted chain, sign-out with the rotated token cannot be undone by the original token', async () => {
    const login = await signIn(false);
    const rotated = await service.refresh(
      login.refreshToken,
      ADMIN_WEB_SESSION_CHANNEL,
    );

    await service.revoke(rotated.refreshToken, ADMIN_WEB_SESSION_CHANNEL);

    await expect(refreshOutcome(login.refreshToken)).resolves.toBe(
      'UnauthorizedException',
    );
    await expect(refreshOutcome(rotated.refreshToken)).resolves.toBe(
      'UnauthorizedException',
    );
    const chain = await chainRow(login.chainId!);
    expect(chain?.revoked_at).toBeInstanceOf(Date);
  });

  it('a chain signed out before its first refresh stays signed out', async () => {
    const login = await signIn(false);

    await service.revoke(login.refreshToken, ADMIN_WEB_SESSION_CHANNEL);

    await expect(refreshOutcome(login.refreshToken)).resolves.toBe(
      'UnauthorizedException',
    );
    const chain = await chainRow(login.chainId!);
    expect(chain?.revoked_at).toBeInstanceOf(Date);
  });

  // Parallel refreshes of one token: exactly one rotates, the others present
  // a token that is no longer current, so the chain ends revoked and the
  // winner's new token is refused too. There is no grace window (#5604
  // review F3); this pins today's behaviour until one is decided.
  it.each([
    ['tracked at sign-in', true],
    ['adopted at the first refresh', false],
  ])(
    'of 5 parallel refreshes of a chain %s, exactly one rotates and the chain then ends',
    async (_label, trackAtLogin) => {
      const login = await signIn(trackAtLogin);

      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          service.refresh(login.refreshToken, ADMIN_WEB_SESSION_CHANNEL),
        ),
      );

      const winners = results.filter((r) => r.status === 'fulfilled');
      const losers = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as Error).constructor.name);
      expect(winners).toHaveLength(1);
      expect(losers).toEqual(Array(4).fill('UnauthorizedException'));
      await expect(chainModel.countDocuments({})).resolves.toBe(1);
      const chain = await chainRow(login.chainId!);
      expect(chain?.revoked_at).toBeInstanceOf(Date);
      const winner = (
        winners[0] as PromiseFulfilledResult<{ refreshToken: string }>
      ).value;
      await expect(refreshOutcome(winner.refreshToken)).resolves.toBe(
        'UnauthorizedException',
      );
    },
  );

  // The chain row is bound to its admin, not only to a chain id and a jti
  // (#5604 review F4, mutant K5). Admin B's token naming admin A's chain id
  // and A's live jti (a leaked id pair, signed with the admin secret) must
  // neither rotate nor revoke A's chain.
  it("admin B's token cannot rotate admin A's chain", async () => {
    const loginA = await signIn(true);
    const before = await chainRow(loginA.chainId!);
    const adminB = await seedAdmin('ops-5604-b');
    const tokenB = new JwtService({}).sign(
      {
        sub: adminB._id,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_channel: ADMIN_WEB_SESSION_CHANNEL,
        session_version: 0,
        remember: false,
        jti: loginA.jti,
        chain: loginA.chainId,
        chain_persisted: true,
      },
      { secret: SECRET, expiresIn: 3600 },
    );

    await expect(refreshOutcome(tokenB)).resolves.toBe('UnauthorizedException');
    await expect(chainRow(loginA.chainId!)).resolves.toMatchObject({
      admin_id: before?.admin_id,
      current_jti: loginA.jti,
      revoked_at: null,
    });
    await expect(refreshOutcome(loginA.refreshToken)).resolves.toBe('rotated');
  });
});
