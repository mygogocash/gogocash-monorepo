import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';

import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { ROLES_KEY } from '../roles.decorator';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { WalletFreezeDto } from './dto/wallet.dto';
import { WalletsController } from './wallets.controller';
import { WalletsService } from './wallets.service';

/**
 * #3479: a wallet freeze is a compliance control. It needs a stated reason,
 * records which admin acted and in which role, and leaves a per-member log.
 *
 * The user store below honours the update predicate the way Mongo does, and
 * the fake transaction restores the snapshot when its body throws. That lets
 * these tests prove the two money-path invariants directly instead of
 * asserting call shapes:
 *   - a freeze and its audit row commit together or not at all;
 *   - two admins racing on the same wallet produce exactly one transition.
 */

type UserDoc = {
  _id: Types.ObjectId;
  market?: string;
  wallet_frozen?: boolean;
  wallet_frozen_at?: Date;
  wallet_frozen_by?: string;
  merged_into_user_id?: unknown;
};

type FakeSession = {
  undo: Array<() => void>;
  withTransaction(body: () => Promise<void>): Promise<void>;
  endSession: jest.Mock;
};

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const ACTOR = { id: 'admin-7', label: 'ops@gogocash.co', role: 'approver' };
const REASON = 'Chargeback dispute opened by the partner';

function matches(doc: UserDoc, filter: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    const actual = (doc as Record<string, unknown>)[key];
    if (key === '_id') {
      if (String(actual) !== String(expected)) return false;
      continue;
    }
    if (expected && typeof expected === 'object' && '$ne' in expected) {
      if (actual === (expected as { $ne: unknown }).$ne) return false;
      continue;
    }
    // Mongo: `{ field: null }` matches a missing field or a null one.
    if (expected === null) {
      if (actual !== undefined && actual !== null) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function buildHarness(initial: Partial<UserDoc> = {}) {
  const userId = new Types.ObjectId();
  const store: { user: UserDoc | null } = {
    user: { _id: userId, market: 'TH', ...initial },
  };
  const activityRows: Record<string, unknown>[] = [];
  const sessionsUsed: unknown[] = [];

  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({
        exec: async () => (store.user ? { ...store.user } : null),
      }),
    })),
    // The read after a lock that matched nothing (`refuseIfMerged`).
    findOne: jest.fn(async () => (store.user ? { ...store.user } : null)),
    findOneAndUpdate: jest.fn(
      (
        filter: Record<string, unknown>,
        update: { $set: Partial<UserDoc> },
        options: { session?: FakeSession },
      ) => {
        sessionsUsed.push(options?.session);
        return {
          lean: () => ({
            exec: async () => {
              // Yield first so two racing callers both read before either
              // writes, the interleaving a real replica set allows.
              await Promise.resolve();
              const doc = store.user;
              if (!doc || !matches(doc, filter)) return null;
              store.user = { ...doc, ...update.$set };
              options?.session?.undo.push(() => {
                store.user = doc;
              });
              return { ...store.user };
            },
          }),
        };
      },
    ),
  };

  const adminActivity = {
    append: jest.fn(),
    appendRequired: jest.fn(
      async (row: Record<string, unknown>, session: FakeSession) => {
        sessionsUsed.push(session);
        activityRows.push(row);
        session?.undo.push(() => {
          activityRows.splice(activityRows.indexOf(row), 1);
        });
      },
    ),
    listEntityHistory: jest.fn(),
  };

  // Each session undoes only its own writes on abort, so a losing racer
  // cannot roll back the winner.
  const connection = {
    startSession: jest.fn(async () => {
      const session: FakeSession = {
        undo: [],
        async withTransaction(body: () => Promise<void>) {
          try {
            await body();
          } catch (error) {
            for (const undo of session.undo.reverse()) undo();
            session.undo = [];
            throw error;
          }
        },
        endSession: jest.fn(async () => undefined),
      };
      return session;
    }),
  };

  const service = Object.create(WalletsService.prototype) as WalletsService;
  const stub = service as unknown as Record<string, unknown>;
  stub['userModel'] = userModel;
  stub['adminActivity'] = adminActivity;
  stub['connection'] = connection;

  return {
    service,
    userId: userId.toHexString(),
    store,
    activityRows,
    sessionsUsed,
    userModel,
    adminActivity,
    connection,
  };
}

describe('WalletFreezeDto (#3479)', () => {
  async function errorsFor(body: unknown) {
    return validate(plainToInstance(WalletFreezeDto, body));
  }

  it('refuses a missing reason', async () => {
    expect(await errorsFor({})).not.toHaveLength(0);
  });

  it('refuses a reason shorter than 5 characters after trimming', async () => {
    expect(await errorsFor({ reason: '   abcd   ' })).not.toHaveLength(0);
  });

  it('refuses a reason longer than 500 characters after trimming', async () => {
    expect(await errorsFor({ reason: 'x'.repeat(501) })).not.toHaveLength(0);
  });

  it('accepts 5 and 500 characters, and trims the stored value', async () => {
    expect(await errorsFor({ reason: '  abcde  ' })).toHaveLength(0);
    expect(await errorsFor({ reason: 'x'.repeat(500) })).toHaveLength(0);
    expect(
      plainToInstance(WalletFreezeDto, { reason: '  abcde  ' }).reason,
    ).toBe('abcde');
  });
});

describe('WalletsService.freeze (#3479)', () => {
  it.each([
    ['missing', undefined],
    ['blank', '    '],
    ['four characters after trimming', '  abcd  '],
    ['501 characters', 'x'.repeat(501)],
    ['not a string', 12345],
  ])(
    'returns 400 and writes nothing when the reason is %s',
    async (_label, reason) => {
      const h = buildHarness();
      await expect(
        h.service.freeze(h.userId, { reason } as never, ACTOR),
      ).rejects.toThrow(BadRequestException);
      expect(h.userModel.findById).not.toHaveBeenCalled();
      expect(h.connection.startSession).not.toHaveBeenCalled();
      expect(h.store.user?.wallet_frozen).toBeUndefined();
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it('sets frozen, frozen_at and frozen_by and writes one audit row with reason, role and market, in one transaction', async () => {
    const h = buildHarness();

    const result = await h.service.freeze(
      h.userId,
      { reason: `  ${REASON}  ` },
      ACTOR,
    );

    expect(h.store.user).toMatchObject({
      wallet_frozen: true,
      wallet_frozen_by: 'admin-7',
    });
    expect(h.store.user?.wallet_frozen_at).toBeInstanceOf(Date);
    expect(result).toMatchObject({
      wallet_frozen: true,
      wallet_frozen_by: 'admin-7',
    });
    expect(h.activityRows).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: 'admin-7',
        actor_label: 'ops@gogocash.co',
        action: 'wallet.frozen',
        entity_type: 'user',
        entity_id: h.userId,
        metadata: expect.objectContaining({
          reason: REASON,
          actor_role: 'approver',
          market: 'TH',
        }),
      }),
    ]);
    // The user write and the audit row ride the same session.
    expect(h.sessionsUsed).toHaveLength(2);
    expect(h.sessionsUsed[0]).toBeDefined();
    expect(h.sessionsUsed[1]).toBe(h.sessionsUsed[0]);
    expect(h.adminActivity.append).not.toHaveBeenCalled();
  });

  it('rolls the freeze back when the audit row cannot be written', async () => {
    const h = buildHarness();
    h.adminActivity.appendRequired.mockRejectedValueOnce(
      new Error('activity write failed'),
    );

    await expect(
      h.service.freeze(h.userId, { reason: REASON }, ACTOR),
    ).rejects.toThrow('activity write failed');
    expect(h.store.user?.wallet_frozen).toBeUndefined();
    expect(h.store.user?.wallet_frozen_by).toBeUndefined();
    expect(h.activityRows).toHaveLength(0);
  });

  it('returns 409 and writes nothing when the wallet is already frozen', async () => {
    const frozenAt = new Date('2026-10-01T03:00:00.000Z');
    const h = buildHarness({
      wallet_frozen: true,
      wallet_frozen_at: frozenAt,
      wallet_frozen_by: 'admin-1',
    });

    await expect(
      h.service.freeze(h.userId, { reason: REASON }, ACTOR),
    ).rejects.toThrow(ConflictException);
    // No re-stamp: the original freeze time and admin survive.
    expect(h.store.user?.wallet_frozen_at).toBe(frozenAt);
    expect(h.store.user?.wallet_frozen_by).toBe('admin-1');
    expect(h.activityRows).toHaveLength(0);
  });

  it('lets exactly one of two racing freezes win and logs it once', async () => {
    const h = buildHarness();

    const results = await Promise.allSettled([
      h.service.freeze(h.userId, { reason: REASON }, ACTOR),
      h.service.freeze(
        h.userId,
        { reason: 'Second admin, same wallet' },
        { id: 'admin-8', label: 'other@gogocash.co', role: 'superadmin' },
      ),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(h.activityRows).toHaveLength(1);
  });

  it('refuses an out-of-scope admin before opening a transaction', async () => {
    const h = buildHarness({ market: 'VN' });

    await expect(
      h.service.freeze(h.userId, { reason: REASON }, ACTOR, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(h.connection.startSession).not.toHaveBeenCalled();
  });

  it('records a null role when the token carries none', async () => {
    const h = buildHarness();
    await h.service.freeze(
      h.userId,
      { reason: REASON },
      { id: 'admin-9', label: 'legacy' },
    );
    expect(h.activityRows[0]).toMatchObject({
      metadata: { actor_role: null },
    });
  });
});

describe('WalletsService.unfreeze (#3479)', () => {
  it('returns 400 and writes nothing without a valid reason', async () => {
    const h = buildHarness({ wallet_frozen: true });
    await expect(
      h.service.unfreeze(h.userId, { reason: 'ok' }, ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(h.connection.startSession).not.toHaveBeenCalled();
    expect(h.store.user?.wallet_frozen).toBe(true);
  });

  it('unfreezes and writes one audit row with reason, role and market', async () => {
    const h = buildHarness({ wallet_frozen: true, wallet_frozen_by: 'a-1' });

    const result = await h.service.unfreeze(
      h.userId,
      { reason: 'Partner closed the dispute' },
      ACTOR,
    );

    expect(result).toMatchObject({ wallet_frozen: false });
    expect(h.store.user?.wallet_frozen).toBe(false);
    expect(h.activityRows).toEqual([
      expect.objectContaining({
        action: 'wallet.unfrozen',
        entity_type: 'user',
        entity_id: h.userId,
        metadata: expect.objectContaining({
          reason: 'Partner closed the dispute',
          actor_role: 'approver',
          market: 'TH',
        }),
      }),
    ]);
    expect(h.sessionsUsed[1]).toBe(h.sessionsUsed[0]);
  });

  it('returns 409 and writes nothing when the wallet is already active', async () => {
    const h = buildHarness();
    await expect(
      h.service.unfreeze(h.userId, { reason: REASON }, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(h.activityRows).toHaveLength(0);
  });

  it('rolls the unfreeze back when the audit row cannot be written', async () => {
    const h = buildHarness({ wallet_frozen: true });
    h.adminActivity.appendRequired.mockRejectedValueOnce(new Error('down'));
    await expect(
      h.service.unfreeze(h.userId, { reason: REASON }, ACTOR),
    ).rejects.toThrow('down');
    expect(h.store.user?.wallet_frozen).toBe(true);
  });

  it('refuses an out-of-scope admin', async () => {
    const h = buildHarness({ market: 'VN', wallet_frozen: true });
    await expect(
      h.service.unfreeze(h.userId, { reason: REASON }, ACTOR, TH_ACCESS),
    ).rejects.toThrow(ForbiddenException);
  });
});

/**
 * #4336 (#5199 review M2): a merged (closed) account's wallet is neither
 * frozen nor unfrozen. The write matches only a row with no merge pointer, so
 * a freeze that waited out a merge is refused on its retry, and a malformed
 * pointer is refused the same way.
 */
describe('WalletsService freeze on a merged account (#4336)', () => {
  it.each([
    ['freeze', false, 'an id', () => new Types.ObjectId()],
    ['unfreeze', true, 'an id', () => new Types.ObjectId()],
    ['freeze', false, 'a malformed value', () => ''],
  ] as const)(
    '%s (frozen: %s, pointer: %s) > 409 merged, nothing written',
    async (action, frozen, _label, pointer) => {
      const h = buildHarness({
        wallet_frozen: frozen,
        merged_into_user_id: pointer(),
      });
      const before = { ...h.store.user };

      await expect(
        h.service[action](h.userId, { reason: REASON }, ACTOR),
      ).rejects.toEqual(new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE));

      expect(h.store.user).toEqual(before);
      expect(h.activityRows).toHaveLength(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ merged_into_user_id: null }),
        expect.anything(),
        expect.anything(),
      );
    },
  );
});

describe('WalletsService.getFreezeLog (#3479)', () => {
  it('returns newest-first freeze rows for this member with reason and role, null for rows written before #3479', async () => {
    const h = buildHarness();
    const newer = new Date('2026-10-20T05:00:00.000Z');
    const older = new Date('2026-08-01T05:00:00.000Z');
    h.adminActivity.listEntityHistory.mockResolvedValue({
      rows: [
        {
          occurred_at: newer,
          action: 'wallet.unfrozen',
          actor_label: 'ops@gogocash.co',
          metadata: {
            reason: 'Dispute closed',
            actor_role: 'approver',
            market: 'TH',
          },
        },
        {
          occurred_at: older,
          action: 'wallet.frozen',
          actor_label: 'legacy-admin',
          metadata: {},
        },
      ],
      total: 7,
      page: 2,
      limit: 2,
    });

    const result = await h.service.getFreezeLog(h.userId, {
      page: '2',
      limit: '2',
    });

    expect(h.adminActivity.listEntityHistory).toHaveBeenCalledWith({
      entity_type: 'user',
      entity_id: h.userId,
      actions: ['wallet.frozen', 'wallet.unfrozen'],
      page: '2',
      limit: '2',
    });
    expect(result).toEqual({
      data: [
        {
          occurred_at: newer,
          action: 'wallet.unfrozen',
          reason: 'Dispute closed',
          actor_label: 'ops@gogocash.co',
          actor_role: 'approver',
        },
        {
          occurred_at: older,
          action: 'wallet.frozen',
          reason: null,
          actor_label: 'legacy-admin',
          actor_role: null,
        },
      ],
      meta: { total: 7, page: 2, limit: 2, totalPages: 4 },
    });
  });

  it('refuses an out-of-scope admin the same way as the other wallet routes', async () => {
    const h = buildHarness({ market: 'VN' });
    await expect(
      h.service.getFreezeLog(h.userId, {}, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(h.adminActivity.listEntityHistory).not.toHaveBeenCalled();
  });
});

describe('WalletsController freeze routes (#3479)', () => {
  const rolesOf = (handler: keyof WalletsController) =>
    Reflect.getMetadata(
      ROLES_KEY,
      (WalletsController.prototype as unknown as Record<string, unknown>)[
        handler
      ] as object,
    );

  it('lets a viewer read the freeze log', () => {
    expect(rolesOf('getFreezeLog')).toEqual(['viewer']);
  });

  it('keeps freeze and unfreeze on the approver tier', () => {
    expect(rolesOf('freeze')).toEqual(['approver']);
    expect(rolesOf('unfreeze')).toEqual(['approver']);
  });

  it('passes the request body reason through to the service', async () => {
    const walletsService = {
      freeze: jest.fn().mockResolvedValue({}),
      unfreeze: jest.fn().mockResolvedValue({}),
    };
    // #5862 R-L7: no scope service is a 403 now; this admin is head office.
    const controller = new WalletsController(
      walletsService as never,
      { appendRead: jest.fn() } as never,
      { resolveFromRequest: jest.fn(async () => HQ_ACCESS) } as never,
    );
    const req = { user: { sub: 'admin-7', username: 'ops', role: 'approver' } };

    await controller.freeze('u1', { reason: REASON }, req as never);
    await controller.unfreeze('u1', { reason: REASON }, req as never);

    expect(walletsService.freeze).toHaveBeenCalledWith(
      'u1',
      { reason: REASON },
      { id: 'admin-7', label: 'ops', role: 'approver' },
      expect.anything(),
    );
    expect(walletsService.unfreeze).toHaveBeenCalledWith(
      'u1',
      { reason: REASON },
      { id: 'admin-7', label: 'ops', role: 'approver' },
      expect.anything(),
    );
  });
});
