import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import {
  AdminSessionService,
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_ACCESS_TTL,
  ADMIN_REFRESH_REUSE_DETECTION_FLAG,
  ADMIN_REFRESH_TOKEN_TYPE,
  type AdminSessionChannel,
  isAdminRefreshReuseDetectionEnabled,
} from './admin-session.service';
import { ADMIN_MCP_SESSION_GENERATION_FLAG } from './admin-mcp-session';
import { MongoAdminSessionAdapter } from './admin-session.mongo.adapter';

const SECRET = 'test-only-admin-secret-not-a-real-credential';

type Row = {
  _id: string;
  email: string;
  username: string;
  role: string;
  session_version?: number;
};

const ADMIN: Row = {
  _id: '507f1f77bcf86cd799439011',
  email: 'root@example.test',
  username: 'root',
  role: 'superadmin',
  session_version: 3,
};

type Chain = {
  admin_id: string;
  chain_id: string;
  session_channel: AdminSessionChannel;
  current_jti: string;
  revoked_at: Date | null;
  expires_at?: Date;
};

/**
 * In-memory model for the chain collection. `findOneAndUpdate` deliberately
 * interprets the update pipeline used by the service so concurrent calls have
 * the same single-document atomicity as MongoDB. Like Mongoose 9, it refuses
 * an array update without `updatePipeline: true` (#5604), so the real-Mongo
 * spec is not the only one that sees a missing option. Like the driver, it
 * returns the document from before the update only when asked for
 * `returnDocument: 'before'`, and the updated one otherwise.
 */
function chainStore(seed: Chain[] = []) {
  const rows = new Map(seed.map((chain) => [chain.chain_id, { ...chain }]));
  type ChainFilter = {
    chain_id: string;
    admin_id?: unknown;
    session_channel?: AdminSessionChannel;
    revoked_at?: null;
  };
  const matches = (row: Chain, filter: ChainFilter) =>
    (filter.admin_id === undefined ||
      String(row.admin_id) === String(filter.admin_id)) &&
    (filter.session_channel === undefined ||
      row.session_channel === filter.session_channel) &&
    (filter.revoked_at === undefined || row.revoked_at === filter.revoked_at);
  const create = jest.fn(async (doc: Chain) => {
    if (rows.has(doc.chain_id)) {
      throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
    rows.set(doc.chain_id, { ...doc });
    return doc;
  });
  const updateOne = jest.fn(
    (
      filter: ChainFilter,
      update: { $setOnInsert?: Chain; $set?: Partial<Chain> },
      options?: { upsert?: boolean },
    ) => ({
      exec: async () => {
        const existing = rows.get(filter.chain_id);
        const matched = existing && matches(existing, filter);
        if (!matched && options?.upsert && update.$setOnInsert) {
          if (existing) {
            throw Object.assign(new Error('duplicate key'), { code: 11000 });
          }
          rows.set(filter.chain_id, {
            ...update.$setOnInsert,
            ...(update.$set ?? {}),
          });
          return { matchedCount: 0, upsertedCount: 1 };
        }
        if (!matched) return { matchedCount: 0, upsertedCount: 0 };
        if (update.$set) Object.assign(existing, update.$set);
        return { matchedCount: 1, upsertedCount: 0 };
      },
    }),
  );
  const findOneAndUpdate = jest.fn(
    (
      filter: ChainFilter,
      pipeline: Array<{
        $set: {
          current_jti: { $cond: [unknown, string, string] };
          expires_at: { $cond: [unknown, Date, string] };
          revoked_at: { $cond: [unknown, string, Date] };
        };
      }>,
      options?: { returnDocument?: string; updatePipeline?: boolean },
    ) => {
      if (Array.isArray(pipeline) && options?.updatePipeline !== true) {
        throw new Error(
          'Cannot pass an array to query updates unless the `updatePipeline` option is set.',
        );
      }
      return {
        lean: () => ({
          exec: async () => {
            const row = rows.get(filter.chain_id);
            if (!row || !matches(row, filter)) {
              return null;
            }

            const before = { ...row };
            const set = pipeline[0].$set;
            const condition = set.current_jti.$cond[0] as {
              $eq: [string, string];
            };
            const presentedJti = condition.$eq[1];
            if (row.current_jti === presentedJti) {
              row.current_jti = set.current_jti.$cond[1];
              row.expires_at = set.expires_at.$cond[1];
            } else {
              row.revoked_at = set.revoked_at.$cond[2];
            }
            return options?.returnDocument === 'before' ? before : { ...row };
          },
        }),
      };
    },
  );

  return { rows, create, updateOne, findOneAndUpdate };
}

function makeService(row: Row | null = ADMIN, chains = chainStore()) {
  const jwt = new JwtService({});
  let currentRow = row ? { ...row } : null;
  const findOne = jest.fn().mockReturnValue({
    lean: () => ({ exec: () => Promise.resolve(currentRow) }),
  });
  const updateOne = jest.fn(
    (filter: {
      _id?: unknown;
      session_version?: number;
      $or?: Array<
        { session_version: number } | { session_version: { $exists: boolean } }
      >;
    }) => ({
      exec: async () => {
        const currentVersion = currentRow?.session_version ?? 0;
        const versionMatches = filter.$or
          ? filter.$or.some((clause) => {
              const expected = clause.session_version;
              return typeof expected === 'number'
                ? currentVersion === expected
                : expected.$exists ===
                    (currentRow?.session_version !== undefined);
            })
          : filter.session_version === currentVersion;
        if (
          currentRow &&
          String(filter._id) === String(currentRow._id) &&
          versionMatches
        ) {
          currentRow = {
            ...currentRow,
            session_version: currentVersion + 1,
          };
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        }
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      },
    }),
  );
  const service = new AdminSessionService(
    jwt,
    new MongoAdminSessionAdapter(
      { findOne, updateOne } as never,
      chains as never,
    ),
  );
  return { service, jwt, findOne, updateOne, chains };
}

const decode = (token: string) =>
  new JwtService({}).verify<Record<string, unknown>>(token, {
    secret: SECRET,
  });

describe('AdminSessionService', () => {
  let previousSecret: string | undefined;
  let previousMcpGeneration: string | undefined;

  beforeAll(() => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    previousMcpGeneration = process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
    process.env.JWT_ADMIN_SECRET = SECRET;
    process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = 'test-mcp-generation-1';
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
    if (previousMcpGeneration === undefined)
      delete process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
    else process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = previousMcpGeneration;
  });
  afterEach(() => {
    delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
  });

  describe('token contract', () => {
    it('signs access and refresh tokens as web sessions', async () => {
      const { service } = makeService();
      const tokens = await service.startSession(ADMIN, { channel: 'web' });

      expect(decode(tokens.accessToken)).toEqual(
        expect.objectContaining({
          typ: ADMIN_ACCESS_TOKEN_TYPE,
          session_channel: 'web',
        }),
      );
      expect(decode(tokens.refreshToken)).toEqual(
        expect.objectContaining({
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_channel: 'web',
        }),
      );
      expect(decode(tokens.accessToken).session_generation).toBeUndefined();
      expect(decode(tokens.refreshToken).session_generation).toBeUndefined();
    });

    it('keeps the access token short lived', async () => {
      const { service } = makeService();
      const { accessToken } = await service.startSession(ADMIN, {
        channel: 'web',
      });
      const claims = decode(accessToken);
      expect(
        (claims.exp as number) - (claims.iat as number),
      ).toBeLessThanOrEqual(ADMIN_ACCESS_TTL);
    });

    it('carries the current session version', async () => {
      const { service } = makeService();
      const { refreshToken } = await service.startSession(ADMIN, {
        channel: 'web',
      });
      expect(decode(refreshToken).session_version).toBe(3);
    });

    it('mints a 15-minute MCP access token with generation and no refresh chain', () => {
      const { service, jwt, chains } = makeService();
      const sign = jest.spyOn(jwt, 'sign');
      const { accessToken } = service.issueMcpAccessToken(ADMIN);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(decode(accessToken)).toEqual(
        expect.objectContaining({
          typ: ADMIN_ACCESS_TOKEN_TYPE,
          session_channel: 'mcp',
          session_generation: 'test-mcp-generation-1',
        }),
      );
      expect(chains.create).not.toHaveBeenCalled();
    });
  });

  describe('refresh channel boundary', () => {
    it('rotates only within the expected web channel', async () => {
      const { service } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });

      const next = await service.refresh(first.refreshToken, 'web');

      expect(next.refreshToken).not.toBe(first.refreshToken);
      expect(decode(next.accessToken).session_channel).toBe('web');
    });

    it('refuses to rotate or revoke a refresh token from the retired native channel', async () => {
      const { service, jwt, chains } = makeService();
      const native = jwt.sign(
        {
          sub: ADMIN._id,
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_channel: 'native',
          session_version: ADMIN.session_version,
          remember: false,
          jti: 'retired-native-jti',
          chain: 'retired-native-chain',
          chain_persisted: true,
          session_generation: 'retired-generation-1',
        },
        { secret: SECRET, expiresIn: '7d' },
      );

      await expect(service.refresh(native, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.revoke(native, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(chains.create).not.toHaveBeenCalled();
      expect(chains.updateOne).not.toHaveBeenCalled();
      expect(chains.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('requires reauthentication for a channel-less legacy refresh token', async () => {
      const { service, jwt, chains } = makeService();
      const legacy = jwt.sign(
        {
          sub: ADMIN._id,
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_version: ADMIN.session_version,
          remember: false,
          jti: 'legacy-jti',
        },
        { secret: SECRET, expiresIn: '7d' },
      );

      await expect(service.refresh(legacy, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(chains.create).not.toHaveBeenCalled();
      expect(chains.updateOne).not.toHaveBeenCalled();
    });

    it('refuses an access token presented as a refresh token', async () => {
      const { service } = makeService();
      const { accessToken } = await service.startSession(ADMIN, {
        channel: 'web',
      });
      await expect(service.refresh(accessToken, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses a token signed with the wrong secret', async () => {
      const { service } = makeService();
      const forged = new JwtService({}).sign(
        {
          sub: ADMIN._id,
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_channel: 'web',
          session_version: 3,
        },
        { secret: 'wrong-secret', expiresIn: '30d' },
      );
      await expect(service.refresh(forged, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('uses the stored admin role and rejects a revoked generation', async () => {
      const issuer = makeService();
      const first = await issuer.service.startSession(ADMIN, {
        channel: 'web',
      });
      const demoted = makeService({ ...ADMIN, role: 'viewer' });
      const next = await demoted.service.refresh(first.refreshToken, 'web');
      expect(decode(next.accessToken).role).toBe('viewer');

      const revoked = makeService({ ...ADMIN, session_version: 4 });
      await expect(
        revoked.service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('returns 503 when the authoritative admin lookup is uncertain', async () => {
      const issuer = makeService();
      const first = await issuer.service.startSession(ADMIN, {
        channel: 'web',
      });
      const reader = makeService();
      reader.findOne.mockReturnValueOnce({
        lean: () => ({
          exec: async () => {
            throw new Error('admin collection unavailable');
          },
        }),
      });

      await expect(
        reader.service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('reuse detection disabled', () => {
    it('defers web chain persistence until the first refresh', async () => {
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });

      expect(chains.create).not.toHaveBeenCalled();
      expect(chains.updateOne).not.toHaveBeenCalled();
      expect(chains.findOneAndUpdate).not.toHaveBeenCalled();

      const next = await service.refresh(first.refreshToken, 'web');

      expect(chains.create).not.toHaveBeenCalled();
      expect(chains.updateOne).toHaveBeenCalledTimes(1);
      expect(chains.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(decode(next.refreshToken).session_channel).toBe('web');
      expect(decode(next.refreshToken).chain).toBe(
        decode(first.refreshToken).chain,
      );
      expect(decode(next.refreshToken).chain_persisted).toBe(true);
    });

    it('writes a revoked tombstone when an unpersisted web login logs out', async () => {
      const { service, updateOne, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });

      await service.revoke(first.refreshToken, 'web');

      expect(updateOne).not.toHaveBeenCalled();
      expect(chains.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          chain_id: decode(first.refreshToken).chain,
          session_channel: 'web',
        }),
        expect.objectContaining({
          $set: { revoked_at: expect.any(Date) },
        }),
        { upsert: true },
      );
      expect([...chains.rows.values()][0].revoked_at).toBeInstanceOf(Date);
      await expect(
        service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('revokes a legacy admin whose zero session version is still missing', async () => {
      const legacyAdmin = { ...ADMIN, session_version: undefined };
      const { service, updateOne, jwt } = makeService(legacyAdmin);
      const refreshToken = jwt.sign(
        {
          sub: legacyAdmin._id,
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_channel: 'web',
          session_version: 0,
          remember: false,
          jti: 'legacy-chainless-jti',
        },
        { secret: SECRET, expiresIn: '7d' },
      );

      await service.revoke(refreshToken, 'web');

      expect(updateOne).toHaveBeenCalledWith(
        {
          _id: expect.anything(),
          $or: [
            { session_version: 0 },
            { session_version: { $exists: false } },
          ],
        },
        { $inc: { session_version: 1 } },
      );
      await expect(service.refresh(refreshToken, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  describe('reuse detection enabled', () => {
    beforeEach(() => {
      process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = 'true';
    });

    it('creates the initial chain during login, not on first refresh', async () => {
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });

      expect(chains.create).toHaveBeenCalledTimes(1);
      expect(decode(first.refreshToken).chain).toEqual(expect.any(String));
      expect([...chains.rows.values()][0]).toEqual(
        expect.objectContaining({ session_channel: 'web' }),
      );
    });

    it('rejects a legacy chainless token instead of inventing a sibling lineage', async () => {
      const { service, chains, jwt } = makeService();
      const jti = 'legacy-web-jti';
      const refreshToken = jwt.sign(
        {
          sub: ADMIN._id,
          typ: ADMIN_REFRESH_TOKEN_TYPE,
          session_channel: 'web',
          session_version: ADMIN.session_version,
          remember: false,
          jti,
        },
        { secret: SECRET, expiresIn: '7d' },
      );

      await expect(service.refresh(refreshToken, 'web')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(chains.updateOne).not.toHaveBeenCalled();
    });

    it('adopts one stable lineage minted while web persistence was disabled', async () => {
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });
      const chainId = String(decode(first.refreshToken).chain);
      process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = 'true';

      const rotated = await service.refresh(first.refreshToken, 'web');

      expect(chains.updateOne).toHaveBeenCalledWith(
        { chain_id: chainId },
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            chain_id: chainId,
            session_channel: 'web',
            current_jti: decode(first.refreshToken).jti,
          }),
        }),
        { upsert: true },
      );
      expect(decode(rotated.refreshToken)).toEqual(
        expect.objectContaining({
          chain: chainId,
          chain_persisted: true,
        }),
      );
    });

    it('converges concurrent unpersisted-chain adoption on one row and one success', async () => {
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
      const { service, chains } = makeService();
      const chainless = await service.startSession(ADMIN, { channel: 'web' });

      const results = await Promise.allSettled([
        service.refresh(chainless.refreshToken, 'web'),
        service.refresh(chainless.refreshToken, 'web'),
      ]);

      expect(chains.rows.size).toBe(1);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
    });

    it('cannot resurrect a logged-out cutover session with an older rotation', async () => {
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });
      process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = 'true';
      const tracked = await service.refresh(first.refreshToken, 'web');

      await service.revoke(tracked.refreshToken, 'web');
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];

      await expect(
        service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(chains.rows.size).toBe(1);
      expect([...chains.rows.values()][0].revoked_at).toBeInstanceOf(Date);
    });

    it('does not bypass a revoked persisted chain when the rollout flag turns off', async () => {
      const { service, chains } = makeService();
      const tracked = await service.startSession(ADMIN, { channel: 'web' });
      await service.revoke(tracked.refreshToken, 'web');
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];

      await expect(
        service.refresh(tracked.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(chains.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect([...chains.rows.values()][0].revoked_at).toBeInstanceOf(Date);
    });

    it('cannot use a revoked token on an off replica to log out another device', async () => {
      const { service, chains, updateOne } = makeService();
      const firstDevice = await service.startSession(ADMIN, { channel: 'web' });
      const secondDevice = await service.startSession(ADMIN, {
        channel: 'web',
      });
      await service.revoke(firstDevice.refreshToken, 'web');
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];

      await service.revoke(firstDevice.refreshToken, 'web');

      expect(updateOne).not.toHaveBeenCalled();
      await expect(
        service.refresh(secondDevice.refreshToken, 'web'),
      ).resolves.toEqual(
        expect.objectContaining({ accessToken: expect.any(String) }),
      );
      expect(
        [...chains.rows.values()].filter((row) => row.revoked_at !== null),
      ).toHaveLength(1);
    });

    it('returns 503 when chainless adoption persistence is uncertain', async () => {
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
      const chains = chainStore();
      const { service } = makeService(ADMIN, chains);
      const chainless = await service.startSession(ADMIN, { channel: 'web' });
      process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = 'true';
      chains.updateOne.mockImplementationOnce(() => ({
        exec: async () => {
          throw new Error('write concern failed');
        },
      }));

      await expect(
        service.refresh(chainless.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('allows at most one success when the same token refreshes concurrently', async () => {
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });

      const results = await Promise.allSettled([
        service.refresh(first.refreshToken, 'web'),
        service.refresh(first.refreshToken, 'web'),
      ]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      expect([...chains.rows.values()][0].revoked_at).toBeInstanceOf(Date);
    });

    it('detects replay, revokes the chain, and rejects its newest token too', async () => {
      const { service } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });
      const second = await service.refresh(first.refreshToken, 'web');

      await expect(
        service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        service.refresh(second.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('keeps independent login sessions in independent chains', async () => {
      const { service, chains } = makeService();
      const phone = await service.startSession(ADMIN, { channel: 'web' });
      const laptop = await service.startSession(ADMIN, { channel: 'web' });

      await expect(
        service.refresh(phone.refreshToken, 'web'),
      ).resolves.toBeDefined();
      await expect(
        service.refresh(laptop.refreshToken, 'web'),
      ).resolves.toBeDefined();
      expect(chains.rows.size).toBe(2);
    });

    it('revokes only the device chain presented at logout', async () => {
      const { service, chains } = makeService();
      const phone = await service.startSession(ADMIN, { channel: 'web' });
      const laptop = await service.startSession(ADMIN, { channel: 'web' });

      await service.revoke(phone.refreshToken, 'web');

      await expect(
        service.refresh(phone.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        service.refresh(laptop.refreshToken, 'web'),
      ).resolves.toBeDefined();
      expect(
        chains.rows.get(String(decode(phone.refreshToken).chain))?.revoked_at,
      ).toBeInstanceOf(Date);
      expect(
        chains.rows.get(String(decode(laptop.refreshToken).chain))?.revoked_at,
      ).toBeNull();
    });

    it('rejects a cross-channel token instead of revoking another session', async () => {
      const { service, chains } = makeService();
      const web = await service.startSession(ADMIN, { channel: 'web' });

      await expect(
        service.revoke(web.refreshToken, 'mcp'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect([...chains.rows.values()][0].revoked_at).toBeNull();
    });

    it('returns 503 when initial chain persistence is uncertain', async () => {
      const chains = chainStore();
      chains.create.mockRejectedValueOnce(new Error('connection reset'));
      const { service } = makeService(ADMIN, chains);

      await expect(
        service.startSession(ADMIN, { channel: 'web' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('returns 503 when atomic rotation or revocation is uncertain', async () => {
      const chains = chainStore();
      const { service } = makeService(ADMIN, chains);
      const first = await service.startSession(ADMIN, { channel: 'web' });
      chains.findOneAndUpdate.mockImplementationOnce(() => ({
        lean: () => ({
          exec: async () => {
            throw new Error('primary stepped down');
          },
        }),
      }));

      await expect(
        service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it.each([
      [
        'missing',
        (chain: Chain, rows: Map<string, Chain>) => {
          rows.delete(chain.chain_id);
        },
      ],
      [
        'revoked',
        (chain: Chain) => {
          chain.revoked_at = new Date('2026-11-01T00:00:00.000Z');
        },
      ],
      // Another admin's chain: the token's subject must own the row (#5604
      // review F4), even when the chain id and the live jti both match.
      [
        'cross-admin',
        (chain: Chain) => {
          chain.admin_id = '507f1f77bcf86cd799439099';
        },
      ],
      [
        'cross-channel',
        (chain: Chain) => {
          chain.session_channel = 'mcp';
        },
      ],
    ])('rejects a %s chain and leaves it as it was', async (_label, alter) => {
      const { service, chains } = makeService();
      const first = await service.startSession(ADMIN, { channel: 'web' });
      const chain = [...chains.rows.values()][0];
      alter(chain, chains.rows);
      const stored = chains.rows.get(chain.chain_id);
      const before = stored ? { ...stored } : undefined;

      await expect(
        service.refresh(first.refreshToken, 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(chains.rows.get(chain.chain_id)).toEqual(before);
    });
  });
});

describe('isAdminRefreshReuseDetectionEnabled', () => {
  it('enables only on the exact string true', () => {
    expect(
      isAdminRefreshReuseDetectionEnabled({
        [ADMIN_REFRESH_REUSE_DETECTION_FLAG]: 'true',
      }),
    ).toBe(true);
    for (const value of ['TRUE', '1', 'yes', 'false', '', undefined]) {
      expect(
        isAdminRefreshReuseDetectionEnabled({
          [ADMIN_REFRESH_REUSE_DETECTION_FLAG]: value,
        }),
      ).toBe(false);
    }
  });
});
