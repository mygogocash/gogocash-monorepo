import { HttpException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import { WithdrawBlockedError } from '../withdraw-analytics';
import {
  SOLANA_ALLOWLIST_ADDED_ACTION,
  SOLANA_ALLOWLIST_REMOVED_ACTION,
  SolanaAllowlistService,
} from './solana-allowlist.service';

// Public contract vectors (§2.3, §5.4) and a derived test key; no real wallet.
const W1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const W2 = 'AK6h7Yc3BxRKzWRz1gMoBs8XWjjceUgon2eY1CRn3grf';
const DEVNET_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const USER = '64f0000000000000004a9011';
const ADMIN = { id: '64f00000000000000000a1b2', label: 'root@example.test' };
const REASON = 'Colosseum judge slot 1, devnet pilot';
const WITHDRAWAL_ID = 'cddbbad6db231771bc0060be';

const lean = <T>(value: T) => ({ lean: () => Promise.resolve(value) });

async function refusalOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  return {
    status: http.getStatus(),
    body: http.getResponse() as Record<string, unknown>,
  };
}

function setup() {
  const session = { id: 'tx-session' };
  const events: string[] = [];
  const entries = {
    findOne: jest.fn().mockReturnValue(lean(null)),
    create: jest.fn(async () => {
      events.push('entry.create');
    }),
    deleteOne: jest.fn(async () => {
      events.push('entry.delete');
    }),
  };
  const bindings = {
    findOne: jest.fn().mockReturnValue(lean(null)),
    findOneAndDelete: jest.fn(() => {
      events.push('binding.delete');
      return lean(null as null | { recipient: string });
    }),
  };
  const withdraws = { findOne: jest.fn().mockReturnValue(lean(null)) };
  const withdrawService = {
    runSerializedWithdrawForRail: jest.fn(
      async (_userId: string, work: (s: unknown) => Promise<unknown>) => {
        events.push('tx.begin');
        const result = await work(session);
        events.push('tx.commit');
        return result;
      },
    ),
  };
  const adminActivity = {
    appendRequired: jest.fn(async () => {
      events.push('audit');
    }),
  };
  const opsAlerts = {
    dispatch: jest.fn(async () => {
      events.push('alert');
      return { status: 'sent' as const };
    }),
  };
  const service = new SolanaAllowlistService(
    entries as never,
    bindings as never,
    withdraws as never,
    withdrawService as never,
    adminActivity as never,
    opsAlerts as never,
  );
  return {
    service,
    session,
    events,
    entries,
    bindings,
    withdraws,
    withdrawService,
    adminActivity,
    opsAlerts,
  };
}

const devnetAdd = (over: Record<string, unknown> = {}) => ({
  cluster: 'devnet' as const,
  railAddresses: [DEVNET_MINT],
  userId: USER,
  wallet: undefined as unknown,
  reason: REASON,
  actor: ADMIN,
  ...over,
});

const mainnetAdd = (over: Record<string, unknown> = {}) =>
  devnetAdd({ cluster: 'mainnet', wallet: W1, ...over });

describe('SolanaAllowlistService.addEntry', () => {
  it('devnet: stores a user-only entry and its audit row in one serialized transaction, then alerts', async () => {
    const t = setup();

    const response = await t.service.addEntry(devnetAdd());

    expect(t.withdrawService.runSerializedWithdrawForRail).toHaveBeenCalledWith(
      USER,
      expect.any(Function),
    );
    const [[docs, options]] = t.entries.create.mock.calls as unknown as [
      [Array<Record<string, unknown>>, { session: unknown }],
    ];
    expect(options).toEqual({ session: t.session });
    expect(docs).toHaveLength(1);
    expect(docs[0]).toEqual({
      user_id: new Types.ObjectId(USER),
      added_by: ADMIN.id,
      added_at: expect.any(Date),
      reason: REASON,
    });
    expect(docs[0]).not.toHaveProperty('wallet');
    expect(t.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: ADMIN.id,
        actor_label: ADMIN.label,
        action: SOLANA_ALLOWLIST_ADDED_ACTION,
        entity_type: 'solana_allowlist',
        entity_id: USER,
        metadata: { cluster: 'devnet', reason: REASON, wallet: null },
      }),
      t.session,
    );
    expect(t.events).toEqual([
      'tx.begin',
      'entry.create',
      'audit',
      'tx.commit',
      'alert',
    ]);
    expect(t.opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.solana.allowlist_changed',
      occurrenceId: expect.stringMatching(new RegExp(`^added:${USER}:`)),
      vars: {
        allowlistChange: 'added',
        cluster: 'devnet',
        userRef: '4a9011',
        actorRef: '00a1b2',
        occurredAt: expect.any(String),
      },
    });
    expect(response).toEqual({
      user_id: USER,
      wallet: null,
      added_by: ADMIN.id,
      added_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      reason: REASON,
    });
  });

  it('mainnet: stores the pinned wallet exactly as given', async () => {
    const t = setup();

    const response = await t.service.addEntry(mainnetAdd());

    const [[docs]] = t.entries.create.mock.calls as unknown as [
      [Array<Record<string, unknown>>],
    ];
    expect(docs[0].wallet).toBe(W1);
    expect(response.wallet).toBe(W1);
    expect(t.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { cluster: 'mainnet', reason: REASON, wallet: W1 },
      }),
      t.session,
    );
  });

  it('mainnet: checks the pinned wallet against bindings and other pins inside the transaction, exactly as given', async () => {
    const t = setup();

    await t.service.addEntry(mainnetAdd());

    const userId = new Types.ObjectId(USER);
    expect(t.bindings.findOne).toHaveBeenCalledWith(
      { recipient: W1 },
      { _id: 0, user_id: 1 },
      { session: t.session },
    );
    expect(t.bindings.findOne).toHaveBeenCalledWith(
      { user_id: userId },
      { _id: 0, recipient: 1 },
      { session: t.session },
    );
    expect(t.entries.findOne).toHaveBeenCalledWith(
      { wallet: W1, user_id: { $ne: userId } },
      { _id: 1 },
      { session: t.session },
    );
  });

  it('mainnet: accepts a wallet the member is already bound to', async () => {
    const t = setup();
    t.bindings.findOne
      .mockReturnValueOnce(lean({ user_id: new Types.ObjectId(USER) }))
      .mockReturnValueOnce(lean({ recipient: W1 }));

    await expect(t.service.addEntry(mainnetAdd())).resolves.toMatchObject({
      wallet: W1,
    });
    expect(t.entries.create).toHaveBeenCalled();
  });

  it.each([
    [
      'bound to another member',
      (t: ReturnType<typeof setup>) =>
        t.bindings.findOne.mockReturnValueOnce(
          lean({ user_id: new Types.ObjectId() }),
        ),
    ],
    [
      'not the wallet this member is already bound to',
      (t: ReturnType<typeof setup>) =>
        t.bindings.findOne
          .mockReturnValueOnce(lean(null))
          .mockReturnValueOnce(lean({ recipient: W2 })),
    ],
    [
      'already pinned by another entry',
      (t: ReturnType<typeof setup>) =>
        t.entries.findOne
          .mockReturnValueOnce(lean(null))
          .mockReturnValueOnce(lean({ _id: new Types.ObjectId() })),
    ],
  ])(
    'mainnet: refuses a wallet %s with 400 SOLANA_ALLOWLIST_WALLET_INVALID, writing nothing',
    async (_label, arrange) => {
      const t = setup();
      arrange(t);

      const { status, body } = await refusalOf(
        t.service.addEntry(mainnetAdd()),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_WALLET_INVALID' });
      expect(JSON.stringify(body)).not.toContain(W1);
      expect(t.entries.create).not.toHaveBeenCalled();
      expect(t.adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
    },
  );

  it('devnet: has no wallet to check, so reads no binding', async () => {
    const t = setup();

    await t.service.addEntry(devnetAdd());

    expect(t.bindings.findOne).not.toHaveBeenCalled();
    expect(t.entries.findOne).toHaveBeenCalledTimes(1);
  });

  it('trims the reason and accepts exactly 10 and exactly 500 characters', async () => {
    for (const reason of ['  0123456789  ', 'x'.repeat(500), 'ก'.repeat(10)]) {
      const t = setup();
      const response = await t.service.addEntry(devnetAdd({ reason }));
      expect(response.reason).toBe(reason.trim());
    }
  });

  it.each([
    ['missing on mainnet', mainnetAdd({ wallet: undefined })],
    ['null on mainnet', mainnetAdd({ wallet: null })],
    ['lower-cased on mainnet', mainnetAdd({ wallet: W1.toLowerCase() })],
    ['padded on mainnet', mainnetAdd({ wallet: ` ${W1}` })],
    ['a rail account on mainnet', mainnetAdd({ wallet: DEVNET_MINT })],
    [
      'the System program on mainnet',
      mainnetAdd({ wallet: '11111111111111111111111111111111' }),
    ],
    ['an object on mainnet', mainnetAdd({ wallet: { $gt: '' } })],
    ['present on devnet', devnetAdd({ wallet: W1 })],
    ['null on devnet', devnetAdd({ wallet: null })],
  ])(
    'refuses a wallet that is %s with 400 SOLANA_ALLOWLIST_WALLET_INVALID, before any write',
    async (_label, input) => {
      const t = setup();

      const { status, body } = await refusalOf(t.service.addEntry(input));

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_WALLET_INVALID' });
      expect(
        t.withdrawService.runSerializedWithdrawForRail,
      ).not.toHaveBeenCalled();
      expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['upper-case hex', '64F0000000000000004A9011'],
    ['too short', '64f000000000000000004a9'],
    ['a number', 42],
    ['an operator object', { $ne: null }],
    ['missing', undefined],
  ])(
    'refuses a user_id that is %s with 400 SOLANA_INVALID_ID, before any query',
    async (_label, userId) => {
      const t = setup();

      const { status, body } = await refusalOf(
        t.service.addEntry(devnetAdd({ userId })),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SOLANA_INVALID_ID' });
      expect(t.entries.findOne).not.toHaveBeenCalled();
      expect(
        t.withdrawService.runSerializedWithdrawForRail,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['missing', undefined],
    ['not a string', 1234567890],
    ['9 characters', '123456789'],
    ['short once trimmed', '   12345678   '],
    ['501 characters', 'x'.repeat(501)],
  ])(
    'refuses a reason that is %s with 400 SOLANA_ADMIN_REASON_INVALID',
    async (_label, reason) => {
      const t = setup();

      const { status, body } = await refusalOf(
        t.service.addEntry(devnetAdd({ reason })),
      );

      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'SOLANA_ADMIN_REASON_INVALID' });
      expect(
        t.withdrawService.runSerializedWithdrawForRail,
      ).not.toHaveBeenCalled();
    },
  );

  it('refuses with 503 SOLANA_RAIL_UNAVAILABLE (maintenance) when no cluster is configured: no mode, no wallet rule', async () => {
    const t = setup();

    const { status, body } = await refusalOf(
      t.service.addEntry(devnetAdd({ cluster: null })),
    );

    expect(status).toBe(503);
    expect(body).toMatchObject({
      code: 'SOLANA_RAIL_UNAVAILABLE',
      unavailable_reason: 'maintenance',
    });
    expect(
      t.withdrawService.runSerializedWithdrawForRail,
    ).not.toHaveBeenCalled();
  });

  it('refuses a second entry for the member with 409 SOLANA_ALLOWLIST_ENTRY_EXISTS, reading inside the transaction', async () => {
    const t = setup();
    t.entries.findOne.mockReturnValue(lean({ _id: new Types.ObjectId() }));

    const { status, body } = await refusalOf(t.service.addEntry(devnetAdd()));

    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS' });
    expect(t.entries.findOne).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER) },
      { _id: 1 },
      { session: t.session },
    );
    expect(t.entries.create).not.toHaveBeenCalled();
    expect(t.adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('maps the unique user_id duplicate (by key pattern, never message text) to 409 SOLANA_ALLOWLIST_ENTRY_EXISTS', async () => {
    const t = setup();
    t.entries.create.mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
        keyPattern: { user_id: 1 },
        keyValue: { user_id: USER },
      }),
    );

    const { status, body } = await refusalOf(t.service.addEntry(devnetAdd()));

    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_ENTRY_EXISTS' });
    expect(JSON.stringify(body)).not.toContain(USER);
    expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('maps any other duplicate key to 409 SOLANA_CONFLICT', async () => {
    const t = setup();
    t.entries.create.mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
        keyPattern: { something_else: 1 },
      }),
    );

    const { status, body } = await refusalOf(t.service.addEntry(devnetAdd()));

    expect(status).toBe(409);
    expect(body).toMatchObject({ code: 'SOLANA_CONFLICT' });
  });

  it('turns the frozen-wallet refusal of the serialized wrapper into 403 SOLANA_WALLET_FROZEN', async () => {
    const t = setup();
    t.withdrawService.runSerializedWithdrawForRail.mockRejectedValueOnce(
      new WithdrawBlockedError('wallet_frozen', undefined, 'frozen', 403),
    );

    const { status, body } = await refusalOf(t.service.addEntry(devnetAdd()));

    expect(status).toBe(403);
    expect(body).toMatchObject({ code: 'SOLANA_WALLET_FROZEN' });
  });

  it('turns "no such member" (a 401 inside the wrapper) into 400 SOLANA_INVALID_ID, never a 401 the console reads as a dead session', async () => {
    const t = setup();
    t.withdrawService.runSerializedWithdrawForRail.mockRejectedValueOnce(
      new UnauthorizedException({ message: 'User not found' }),
    );

    const { status, body } = await refusalOf(t.service.addEntry(devnetAdd()));

    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'SOLANA_INVALID_ID' });
  });

  it('given a failed audit write > then the change aborts and no alert goes out', async () => {
    const t = setup();
    const failure = new Error('audit write failed');
    t.adminActivity.appendRequired.mockRejectedValueOnce(failure);

    await expect(t.service.addEntry(devnetAdd())).rejects.toBe(failure);
    expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('given an alert that fails to dispatch > then the committed change still succeeds', async () => {
    const t = setup();
    t.opsAlerts.dispatch.mockRejectedValueOnce(new Error('mail down'));

    await expect(t.service.addEntry(devnetAdd())).resolves.toMatchObject({
      user_id: USER,
    });
  });
});

describe('SolanaAllowlistService.removeEntry', () => {
  const remove = (over: Record<string, unknown> = {}) => ({
    cluster: 'devnet' as const,
    userId: USER,
    reason: 'Judging closed; slot 1 retired',
    actor: ADMIN,
    ...over,
  });

  function withEntry(
    t: ReturnType<typeof setup>,
    entry: Record<string, unknown> = {},
  ) {
    t.entries.findOne.mockReturnValue(
      lean({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(USER),
        added_by: ADMIN.id,
        added_at: new Date('2026-10-02T00:00:00.000Z'),
        reason: REASON,
        ...entry,
      }),
    );
  }

  it('deletes the entry AND the member’s wallet binding inside the serialized transaction, audits, then alerts', async () => {
    const t = setup();
    withEntry(t);
    t.bindings.findOneAndDelete.mockImplementationOnce(() => {
      t.events.push('binding.delete');
      return lean({ recipient: W2 });
    });

    await expect(t.service.removeEntry(remove())).resolves.toBeUndefined();

    const userId = new Types.ObjectId(USER);
    expect(t.withdraws.findOne).toHaveBeenCalledWith(
      { user_id: userId, method: 'solana_usdc', solana_slot_active: true },
      { _id: 1 },
      { session: t.session },
    );
    expect(t.entries.deleteOne).toHaveBeenCalledWith(
      { user_id: userId },
      { session: t.session },
    );
    expect(t.bindings.findOneAndDelete).toHaveBeenCalledWith(
      { user_id: userId },
      { session: t.session },
    );
    expect(t.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SOLANA_ALLOWLIST_REMOVED_ACTION,
        entity_type: 'solana_allowlist',
        entity_id: USER,
        metadata: {
          cluster: 'devnet',
          reason: 'Judging closed; slot 1 retired',
          wallet: null,
          bound_wallet: W2,
        },
      }),
      t.session,
    );
    expect(t.events).toEqual([
      'tx.begin',
      'entry.delete',
      'binding.delete',
      'audit',
      'tx.commit',
      'alert',
    ]);
    expect(t.opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.solana.allowlist_changed',
        vars: expect.objectContaining({
          allowlistChange: 'removed',
          cluster: 'devnet',
        }),
      }),
    );
  });

  it('given a member with no binding yet > then it removes the entry and records no bound wallet', async () => {
    const t = setup();
    withEntry(t, { wallet: W1 });

    await t.service.removeEntry(remove({ cluster: 'mainnet' }));

    expect(t.entries.deleteOne).toHaveBeenCalled();
    expect(t.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ wallet: W1, bound_wallet: null }),
      }),
      t.session,
    );
  });

  it('refuses with 409 SOLANA_ACTIVE_CLAIM while the member has an active slot, and changes nothing', async () => {
    const t = setup();
    withEntry(t);
    t.withdraws.findOne.mockReturnValue(
      lean({ _id: new Types.ObjectId(WITHDRAWAL_ID) }),
    );

    const { status, body } = await refusalOf(t.service.removeEntry(remove()));

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: 'SOLANA_ACTIVE_CLAIM',
      active_withdrawal_id: WITHDRAWAL_ID,
    });
    expect(t.entries.deleteOne).not.toHaveBeenCalled();
    expect(t.bindings.findOneAndDelete).not.toHaveBeenCalled();
    expect(t.adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(t.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('refuses with 404 SOLANA_ALLOWLIST_ENTRY_NOT_FOUND without taking the member lock', async () => {
    const t = setup();

    const { status, body } = await refusalOf(t.service.removeEntry(remove()));

    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_ENTRY_NOT_FOUND' });
    expect(
      t.withdrawService.runSerializedWithdrawForRail,
    ).not.toHaveBeenCalled();
  });

  it('refuses with 404 when the entry disappears before the lock is held', async () => {
    const t = setup();
    t.entries.findOne
      .mockReturnValueOnce(lean({ _id: new Types.ObjectId() }))
      .mockReturnValueOnce(lean(null));

    const { status, body } = await refusalOf(t.service.removeEntry(remove()));

    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'SOLANA_ALLOWLIST_ENTRY_NOT_FOUND' });
    expect(t.entries.deleteOne).not.toHaveBeenCalled();
  });

  // Contract v0 §7.3 runs the removal inside runSerializedWithdrawForRail, a
  // thin wrapper over the frozen-wallet refusal (§7.2). The operator path for
  // a frozen member is: pause the rail, unfreeze, remove, re-freeze.
  it('turns a frozen member into 403 SOLANA_WALLET_FROZEN', async () => {
    const t = setup();
    withEntry(t);
    t.withdrawService.runSerializedWithdrawForRail.mockRejectedValueOnce(
      new WithdrawBlockedError('wallet_frozen', undefined, 'frozen', 403),
    );

    const { status, body } = await refusalOf(t.service.removeEntry(remove()));

    expect(status).toBe(403);
    expect(body).toMatchObject({ code: 'SOLANA_WALLET_FROZEN' });
  });

  it('refuses a malformed id and a missing reason before any query', async () => {
    const t = setup();

    expect(
      (await refusalOf(t.service.removeEntry(remove({ userId: 'nope' })))).body,
    ).toMatchObject({ code: 'SOLANA_INVALID_ID' });
    expect(
      (await refusalOf(t.service.removeEntry(remove({ reason: undefined }))))
        .body,
    ).toMatchObject({ code: 'SOLANA_ADMIN_REASON_INVALID' });
    expect(t.entries.findOne).not.toHaveBeenCalled();
  });

  it('works without a configured cluster: removing access never depends on the rail config', async () => {
    const t = setup();
    withEntry(t);

    await t.service.removeEntry(remove({ cluster: null }));

    expect(t.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ cluster: null }),
      }),
      t.session,
    );
    const [[alert]] = t.opsAlerts.dispatch.mock.calls as unknown as [
      [{ vars: Record<string, unknown> }],
    ];
    expect(alert.vars).not.toHaveProperty('cluster');
  });
});

describe('SolanaAllowlistService.findEntry', () => {
  it('returns the stored entry in the API shape, or null', async () => {
    const t = setup();
    const addedAt = new Date('2026-10-02T06:20:00.000Z');
    t.entries.findOne.mockReturnValueOnce(
      lean({
        user_id: new Types.ObjectId(USER),
        wallet: W1,
        added_by: ADMIN.id,
        added_at: addedAt,
        reason: REASON,
      }),
    );

    await expect(
      t.service.findEntry(USER, t.session as never),
    ).resolves.toEqual({
      user_id: USER,
      wallet: W1,
      added_by: ADMIN.id,
      added_at: '2026-10-02T06:20:00.000Z',
      reason: REASON,
    });
    expect(t.entries.findOne).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER) },
      null,
      { session: t.session },
    );
    await expect(t.service.findEntry(USER)).resolves.toBeNull();
  });
});
