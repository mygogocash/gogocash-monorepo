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
import {
  ADMIN_REFRESH_REUSE_DETECTION_FLAG,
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
      adminModel,
      chainModel,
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

  async function seedAdmin() {
    const row = await adminModel.create({
      email: 'ops-5604@example.test',
      password: 'hash-not-used-here',
      role: 'support',
      session_version: 0,
      username: 'ops-5604',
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
});
