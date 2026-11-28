import { Mongoose, Types } from 'mongoose';

import {
  ADMIN_POINT_GRANT_COLLECTION,
  ADMIN_POINT_GRANT_FAILURE_REASONS,
  ADMIN_POINT_GRANT_INDEXES,
  ADMIN_POINT_GRANT_STATUSES,
  ADMIN_POINT_GRANT_WHEN_VALUES,
  AdminPointGrant,
  AdminPointGrantSchema,
  ensureAdminPointGrantIndexes,
} from './admin-point-grant.schema';

/**
 * #4970 S1 (BE-13, contract #6151 "Mongo schema and indexes"): the
 * `admin_point_grants` collection and its five indexes. No route, credit or
 * cron uses it yet.
 */

const NOW = new Date('2026-11-28T03:00:00.000Z');
const LATER = new Date('2026-12-01T03:00:00.000Z');

function grantModel() {
  return new Mongoose().model(AdminPointGrant.name, AdminPointGrantSchema);
}

function laterGrant(overrides: Record<string, unknown> = {}) {
  return {
    status: 'scheduled',
    when: 'later',
    give_at: LATER,
    user_id: new Types.ObjectId(),
    point_name: 'Welcome gift',
    points: 500,
    action: 'admin_grant:Welcome gift',
    idempotency_key: 'grant-key-1',
    asked_by: 'admin-7',
    asked_by_name: 'Admin A',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function approvalGrant(overrides: Record<string, unknown> = {}) {
  const { give_at: _giveAt, ...rest } = laterGrant();
  return {
    ...rest,
    status: 'waiting_approval',
    when: 'approval',
    ...overrides,
  };
}

async function errorPaths(doc: Record<string, unknown>): Promise<string[]> {
  const Model = grantModel();
  try {
    await new Model(doc).validate();
    return [];
  } catch (error) {
    return Object.keys((error as { errors: Record<string, unknown> }).errors);
  }
}

describe('AdminPointGrant collection', () => {
  it('lives in admin_point_grants and never builds indexes on deploy', () => {
    expect(ADMIN_POINT_GRANT_COLLECTION).toBe('admin_point_grants');
    expect(AdminPointGrantSchema.get('collection')).toBe('admin_point_grants');
    expect(AdminPointGrantSchema.get('autoIndex')).toBe(false);
  });

  it('names the five statuses, two whens and seven failure reasons of the contract', () => {
    expect(ADMIN_POINT_GRANT_STATUSES).toEqual([
      'scheduled',
      'waiting_approval',
      'given',
      'could_not_give',
      'cancelled',
    ]);
    expect(ADMIN_POINT_GRANT_WHEN_VALUES).toEqual(['later', 'approval']);
    expect(ADMIN_POINT_GRANT_FAILURE_REASONS).toEqual([
      'account_closed',
      'account_disabled',
      'account_merged',
      'member_missing',
      'wallet_frozen',
      'missed_time',
      'own_account',
    ]);
  });
});

describe('AdminPointGrant indexes', () => {
  it('lists exactly the five contract indexes', () => {
    expect(ADMIN_POINT_GRANT_INDEXES).toEqual([
      {
        name: 'uniq_admin_point_grant_command_key',
        key: { idempotency_key: 1 },
        unique: true,
      },
      {
        name: 'uniq_admin_point_grant_ledger',
        key: { ledger_point_id: 1 },
        unique: true,
        partialFilterExpression: { status: 'given' },
      },
      {
        name: 'admin_point_grant_due',
        key: { status: 1, give_at: 1, _id: 1 },
        partialFilterExpression: { status: 'scheduled' },
      },
      {
        name: 'admin_point_grant_list',
        key: { created_at: -1, _id: -1 },
      },
      {
        name: 'admin_point_grant_expiry',
        key: { created_at: 1, _id: 1 },
        partialFilterExpression: { status: 'waiting_approval' },
      },
    ]);
  });

  it('keeps the field order of every compound key', () => {
    const order = (keys: Record<string, unknown>[]) =>
      keys.map((key) => Object.keys(key));
    expect(order(ADMIN_POINT_GRANT_INDEXES.map((index) => index.key))).toEqual([
      ['idempotency_key'],
      ['ledger_point_id'],
      ['status', 'give_at', '_id'],
      ['created_at', '_id'],
      ['created_at', '_id'],
    ]);
    expect(
      order(AdminPointGrantSchema.indexes().map(([key]) => ({ ...key }))),
    ).toEqual(order(ADMIN_POINT_GRANT_INDEXES.map((index) => index.key)));
  });

  it('declares on the schema the same five indexes and no other', () => {
    const declared = AdminPointGrantSchema.indexes().map(([key, options]) => ({
      key,
      name: options?.name,
      unique: options?.unique,
      partialFilterExpression: options?.partialFilterExpression,
    }));
    expect(declared).toEqual(
      ADMIN_POINT_GRANT_INDEXES.map((index) => ({
        key: index.key,
        name: index.name,
        unique: index.unique,
        partialFilterExpression: index.partialFilterExpression,
      })),
    );
  });
});

describe('AdminPointGrant fields', () => {
  it('accepts a give-later grant and a wait-for-approval grant', async () => {
    expect(await errorPaths(laterGrant())).toEqual([]);
    expect(await errorPaths(approvalGrant())).toEqual([]);
  });

  it('accepts a finished grant with its approval, ledger and lease fields', async () => {
    expect(
      await errorPaths(
        laterGrant({
          status: 'given',
          approved_by: 'admin-9',
          approved_by_name: 'Admin B',
          approved_at: NOW,
          ledger_point_id: new Types.ObjectId(),
          lease_token: 'lease-1',
          lease_expires_at: LATER,
        }),
      ),
    ).toEqual([]);
    expect(
      await errorPaths(
        laterGrant({
          status: 'could_not_give',
          failure_reason: 'wallet_frozen',
        }),
      ),
    ).toEqual([]);
    expect(
      await errorPaths(
        laterGrant({
          status: 'cancelled',
          cancelled_by: 'admin-9',
          cancelled_by_name: 'Admin B',
          cancelled_at: NOW,
          cancel_reason: 'x'.repeat(200),
        }),
      ),
    ).toEqual([]);
  });

  it.each(['status', 'when', 'user_id', 'point_name', 'points', 'action'])(
    'requires %s',
    async (field) => {
      const doc: Record<string, unknown> = laterGrant();
      delete doc[field];
      expect(await errorPaths(doc)).toContain(field);
    },
  );

  it.each(['idempotency_key', 'asked_by', 'asked_by_name'])(
    'requires %s',
    async (field) => {
      const doc: Record<string, unknown> = laterGrant();
      delete doc[field];
      expect(await errorPaths(doc)).toContain(field);
    },
  );

  it('refuses a status or a when the contract does not name', async () => {
    expect(await errorPaths(laterGrant({ status: 'paid' }))).toContain(
      'status',
    );
    expect(await errorPaths(laterGrant({ when: 'now' }))).toContain('when');
  });

  it('refuses a failure reason the contract does not name', async () => {
    expect(
      await errorPaths(
        laterGrant({ status: 'could_not_give', failure_reason: 'unknown' }),
      ),
    ).toContain('failure_reason');
  });

  it('requires give_at for later and forbids it for approval', async () => {
    const { give_at: _giveAt, ...withoutGiveAt } = laterGrant();
    expect(await errorPaths(withoutGiveAt)).toContain('give_at');
    expect(await errorPaths(approvalGrant({ give_at: LATER }))).toContain(
      'give_at',
    );
  });

  it('keeps points to whole numbers from 1 to 10,000,000', async () => {
    expect(await errorPaths(laterGrant({ points: 1 }))).toEqual([]);
    expect(await errorPaths(laterGrant({ points: 10_000_000 }))).toEqual([]);
    expect(await errorPaths(laterGrant({ points: 0 }))).toContain('points');
    expect(await errorPaths(laterGrant({ points: 10_000_001 }))).toContain(
      'points',
    );
    expect(await errorPaths(laterGrant({ points: 1.5 }))).toContain('points');
    expect(await errorPaths(laterGrant({ points: -5 }))).toContain('points');
  });

  it('keeps point_name to 1 to 120 characters with no control character', async () => {
    expect(
      await errorPaths(laterGrant({ point_name: 'a'.repeat(120) })),
    ).toEqual([]);
    expect(
      await errorPaths(laterGrant({ point_name: 'a'.repeat(121) })),
    ).toContain('point_name');
    expect(await errorPaths(laterGrant({ point_name: '' }))).toContain(
      'point_name',
    );
    expect(
      await errorPaths(laterGrant({ point_name: 'bad\u0007name' })),
    ).toContain('point_name');
    expect(await errorPaths(laterGrant({ point_name: 'bad\nname' }))).toContain(
      'point_name',
    );
    for (const bad of ['\u001f', '\u007f', '\u0080', '\u009f']) {
      expect(
        await errorPaths(laterGrant({ point_name: `bad${bad}name` })),
      ).toContain('point_name');
    }
    for (const fine of ['\u0020', '\u00a0', '\u00e9']) {
      expect(
        await errorPaths(laterGrant({ point_name: `ok${fine}name` })),
      ).toEqual([]);
    }
  });

  it('keeps the command key to the Give now charset and 128 characters', async () => {
    expect(
      await errorPaths(laterGrant({ idempotency_key: 'a'.repeat(128) })),
    ).toEqual([]);
    expect(
      await errorPaths(laterGrant({ idempotency_key: 'Aa0._:-' })),
    ).toEqual([]);
    expect(
      await errorPaths(laterGrant({ idempotency_key: 'a'.repeat(129) })),
    ).toContain('idempotency_key');
    expect(
      await errorPaths(laterGrant({ idempotency_key: 'has space' })),
    ).toContain('idempotency_key');
    expect(await errorPaths(laterGrant({ idempotency_key: '' }))).toContain(
      'idempotency_key',
    );
  });

  it('keeps a cancel reason to 200 characters', async () => {
    expect(
      await errorPaths(laterGrant({ cancel_reason: 'x'.repeat(201) })),
    ).toContain('cancel_reason');
  });

  it('stamps created_at and updated_at itself', () => {
    expect(AdminPointGrantSchema.get('timestamps')).toEqual({
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    });
    expect(AdminPointGrantSchema.path('created_at')).toBeDefined();
    expect(AdminPointGrantSchema.path('updated_at')).toBeDefined();
  });
});

describe('ensureAdminPointGrantIndexes', () => {
  it('builds the indexes once for concurrent callers', async () => {
    const model = { createIndexes: jest.fn().mockResolvedValue(undefined) };
    await Promise.all([
      ensureAdminPointGrantIndexes(model),
      ensureAdminPointGrantIndexes(model),
    ]);
    await ensureAdminPointGrantIndexes(model);
    expect(model.createIndexes).toHaveBeenCalledTimes(1);
  });

  it('builds again for another model', async () => {
    const a = { createIndexes: jest.fn().mockResolvedValue(undefined) };
    const b = { createIndexes: jest.fn().mockResolvedValue(undefined) };
    await ensureAdminPointGrantIndexes(a);
    await ensureAdminPointGrantIndexes(b);
    expect(a.createIndexes).toHaveBeenCalledTimes(1);
    expect(b.createIndexes).toHaveBeenCalledTimes(1);
  });

  it('rejects when the build fails and tries again on the next call', async () => {
    const model = {
      createIndexes: jest
        .fn()
        .mockRejectedValueOnce(new Error('index build failed'))
        .mockResolvedValue(undefined),
    };
    await expect(ensureAdminPointGrantIndexes(model)).rejects.toThrow(
      'index build failed',
    );
    await expect(ensureAdminPointGrantIndexes(model)).resolves.toBeUndefined();
    expect(model.createIndexes).toHaveBeenCalledTimes(2);
  });

  it('does not report ready while the build is still running', async () => {
    let finish: () => void = () => undefined;
    const model = {
      createIndexes: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    let done = false;
    const pending = ensureAdminPointGrantIndexes(model).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await pending;
    expect(done).toBe(true);
  });
});
