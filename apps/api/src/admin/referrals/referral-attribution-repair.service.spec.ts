import { Types } from 'mongoose';

import { NO_INVITER_YET } from 'src/user/referral-claim-settle';
import { ReferralAttributionRepairService } from './referral-attribution-repair.service';
import { MongoReferralAttributionRepairAdapter } from './referral-attribution-repair.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { hashRepairRecord } from './referral-attribution-repair';

/**
 * #2608 — the Mongo adapter. The rules are tested in
 * referral-attribution-repair.spec.ts; this pins the two conditional writes
 * that make a race safe, and that every write rides the transaction's session.
 */

const FRIEND = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';

function build(
  modifiedCount = 1,
  models: { questOutboxModel?: unknown; questProgressModel?: unknown } = {},
) {
  const userModel = {
    updateOne: jest.fn(async () => ({ modifiedCount })),
    db: { startSession: jest.fn() },
  };
  const adapter = new MongoReferralAttributionRepairAdapter(
    userModel as never,
    {} as never,
    {} as never,
    {} as never,
    (models.questOutboxModel ?? {}) as never,
    (models.questProgressModel ?? {}) as never,
  );
  const service = new ReferralAttributionRepairService(adapter, {} as never);
  void service;
  type Store = {
    setInviterIfUnset(f: string, i: string, s?: unknown): Promise<boolean>;
    restoreInviterIfStill(
      f: string,
      e: string,
      p: string | null,
      s?: unknown,
    ): Promise<boolean>;
    queueJoinPoints(
      f: string,
      i: string,
      at: Date,
      s?: unknown,
    ): Promise<string>;
    questPointsEarned(f: string, i: string, s?: unknown): Promise<boolean>;
    joinPointsUnsettled(f: string, s?: unknown): Promise<boolean>;
  };
  const store = adapter.store() as unknown as Store;
  return { store, userModel };
}

describe('ReferralAttributionRepairService store (#2608)', () => {
  const session = { id: 'txn' };

  it('only fills an EMPTY inviter, inside the session', async () => {
    const { store, userModel } = build();

    await expect(
      store.setInviterIfUnset(FRIEND, INVITER, session),
    ).resolves.toBe(true);
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(FRIEND), $or: NO_INVITER_YET },
      { $set: { referred_by: INVITER } },
      { session },
    );
  });

  it('reports a lost race as false rather than success', async () => {
    const { store } = build(0);
    await expect(
      store.setInviterIfUnset(FRIEND, INVITER, session),
    ).resolves.toBe(false);
  });

  it('undo restores only while the repaired inviter is still recorded', async () => {
    const { store, userModel } = build();

    await store.restoreInviterIfStill(FRIEND, INVITER, null, session);
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(FRIEND), referred_by: INVITER },
      { $unset: { referred_by: '' } },
      { session },
    );
  });
});

describe('ReferralAttributionRepairService history names (#4067)', () => {
  const SUDA = '66e9a0b1c2d3e4f5a6b7c8d9';
  const MALI = '670a8b13c2d94e5f6a7b8c90';
  const TH_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };

  function historyChain(result: unknown) {
    const chain = {
      exec: jest.fn().mockResolvedValue(result),
      lean: jest.fn(),
      select: jest.fn(),
      session: jest.fn(),
      sort: jest.fn(),
    };
    chain.lean.mockReturnValue(chain);
    chain.select.mockReturnValue(chain);
    chain.session.mockReturnValue(chain);
    chain.sort.mockReturnValue(chain);
    return chain;
  }

  /** A stored repair row whose hash holds, as the chain writes it. */
  function stored(
    seq: number,
    patch: {
      action?: 'set' | 'undo';
      from_inviter?: string | null;
      to_inviter?: string | null;
      reverts?: string | null;
    },
  ) {
    const draft = {
      seq,
      action: patch.action ?? 'set',
      friend_id: FRIEND,
      from_inviter: patch.from_inviter ?? null,
      to_inviter: patch.to_inviter ?? null,
      actor_id: 'admin-1',
      actor_label: 'nok.s',
      reason: 'Ticket 4410 wrong code given by support',
      occurred_at: new Date(Date.UTC(2026, 8, 20 + seq, 9, 40)),
      reverts: patch.reverts ?? null,
      prev_hash: null,
    };
    return {
      _id: new Types.ObjectId(),
      ...draft,
      hash: hashRepairRecord(draft),
    };
  }

  function historyService(rows: unknown[], people: unknown[]) {
    const userModel = {
      findById: jest.fn(() => historyChain({ _id: FRIEND, market: 'TH' })),
      find: jest.fn((_filter: Record<string, any>) => historyChain(people)),
    };
    const repairModel = { find: jest.fn(() => historyChain(rows)) };
    const adapter = new MongoReferralAttributionRepairAdapter(
      userModel as never,
      {} as never,
      repairModel as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const service = new ReferralAttributionRepairService(adapter, {} as never);
    return { service, userModel };
  }

  it('names each inviter beside the id, and naming leaves every hash holding', async () => {
    const first = stored(1, { to_inviter: SUDA });
    const rows = [
      first,
      stored(2, {
        action: 'undo',
        from_inviter: SUDA,
        reverts: String(first._id),
      }),
      // Typed in capitals by an operator: still the same member.
      stored(3, { to_inviter: MALI.toUpperCase() }),
    ];
    const { service } = historyService(rows, [
      { _id: new Types.ObjectId(SUDA), username: 'suda.r' },
      { _id: new Types.ObjectId(MALI), username: 'mali.t' },
    ]);

    const { items } = await service.history(FRIEND, HQ_ACCESS);

    expect(
      items.map((item) => [item.from_inviter_name, item.to_inviter_name]),
    ).toEqual([
      ['', 'suda.r'],
      ['suda.r', ''],
      ['', 'mali.t'],
    ]);
    expect(items.map((item) => item.to_inviter)).toEqual([
      SUDA,
      null,
      MALI.toUpperCase(),
    ]);
    expect(items.every((item) => item.hash_ok)).toBe(true);
    expect(items[0].undone).toBe(true);
  });

  it("reads every name at once, inside the operator's markets; an inviter outside them stays unnamed", async () => {
    const rows = [
      stored(1, { to_inviter: SUDA }),
      stored(2, { to_inviter: MALI }),
    ];
    // Only SUDA comes back: MALI is outside Thailand, or gone.
    const { service, userModel } = historyService(rows, [
      { _id: new Types.ObjectId(SUDA), username: 'suda.r' },
    ]);

    const { items } = await service.history(FRIEND, TH_ACCESS);

    expect(userModel.find).toHaveBeenCalledTimes(1);
    const filter = userModel.find.mock.calls[0][0];
    expect(filter.market).toEqual({ $in: ['TH', null] });
    expect(filter._id.$in.map(String).sort()).toEqual([MALI, SUDA].sort());
    expect(items.map((item) => item.to_inviter_name)).toEqual(['suda.r', '']);
    expect(items[1].to_inviter).toBe(MALI);
  });

  it('a history naming nobody it can look up reads no names', async () => {
    const { service, userModel } = historyService(
      [stored(1, { to_inviter: 'legacy-code' })],
      [],
    );

    const { items } = await service.history(FRIEND, HQ_ACCESS);

    expect(userModel.find).not.toHaveBeenCalled();
    expect(items[0].to_inviter_name).toBe('');
    expect(items[0].hash_ok).toBe(true);
  });
});

describe('ReferralAttributionRepairService join points (#2608 D17)', () => {
  const session = { id: 'txn' };
  const QUEUED_AT = new Date('2026-10-28T03:00:00.000Z');
  const EVENT_ID = `account:${FRIEND}:attribution_repaired:v1`;

  function queryChain(result: unknown) {
    const chain = {
      exec: jest.fn().mockResolvedValue(result),
      lean: jest.fn(),
      select: jest.fn(),
      session: jest.fn(),
    };
    chain.lean.mockReturnValue(chain);
    chain.select.mockReturnValue(chain);
    chain.session.mockReturnValue(chain);
    return chain;
  }

  // 16 RED: store.queueJoinPoints is not a function on main
  it('queues the shared rescue row, insert-only, inside the session', async () => {
    const questOutboxModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 1, matchedCount: 0 })),
    };
    const { store } = build(1, { questOutboxModel });
    await expect(
      store.queueJoinPoints(FRIEND, INVITER, QUEUED_AT, session),
    ).resolves.toBe('queued');
    expect(questOutboxModel.updateOne).toHaveBeenCalledWith(
      { source_type: 'account_registration', source_event_id: EVENT_ID },
      {
        $setOnInsert: {
          source_type: 'account_registration',
          source_event_id: EVENT_ID,
          aggregate_id: FRIEND,
          event_type: 'attribution_repaired',
          transition_version: 1,
          occurred_at: QUEUED_AT,
          payload: {
            user_id: FRIEND,
            referrer_id: INVITER,
            base_referral_reconciliation_required: true,
          },
          status: 'pending',
          attempts: 0,
          available_at: QUEUED_AT,
        },
      },
      { upsert: true, session },
    );
  });

  // 17 RED: not a function on main
  it('answers already_queued when an earlier rescue of this friend holds the row', async () => {
    const questOutboxModel = {
      updateOne: jest.fn(async () => ({ upsertedCount: 0, matchedCount: 1 })),
    };
    const { store } = build(1, { questOutboxModel });
    await expect(
      store.queueJoinPoints(FRIEND, INVITER, QUEUED_AT, session),
    ).resolves.toBe('already_queued');
  });

  // 18 RED: not a function on main
  it('lets a queue failure throw, so the repair transaction rolls back', async () => {
    const questOutboxModel = {
      updateOne: jest.fn(async () => {
        throw new Error('outbox down');
      }),
    };
    const { store } = build(1, { questOutboxModel });
    await expect(
      store.queueJoinPoints(FRIEND, INVITER, QUEUED_AT, session),
    ).rejects.toThrow('outbox down');
  });

  // 19 RED: not a function on main
  it('asks whether this inviter was ever paid quest points for this friend, on either half, inside the session', async () => {
    const chain = queryChain({ _id: 'p1' });
    const questProgressModel = { findOne: jest.fn(() => chain) };
    const { store } = build(1, { questProgressModel });
    await expect(
      store.questPointsEarned(FRIEND, INVITER, session),
    ).resolves.toBe(true);
    expect(questProgressModel.findOne).toHaveBeenCalledWith({
      progress_scope_key: {
        $in: [
          `referrer:${INVITER}:referee:${FRIEND}:stage:joined`,
          `referrer:${INVITER}:referee:${FRIEND}:stage:purchased`,
        ],
      },
      $or: [
        { active_award: true },
        { completed: true },
        { award_epoch: { $gt: 0 } },
      ],
    });
    expect(chain.select).toHaveBeenCalledWith('_id');
    expect(chain.session).toHaveBeenCalledWith(session);
  });

  // 20 RED: not a function on main
  it('answers no when no paid progress row exists', async () => {
    const questProgressModel = { findOne: jest.fn(() => queryChain(null)) };
    const { store } = build(1, { questProgressModel });
    await expect(
      store.questPointsEarned(FRIEND, INVITER, session),
    ).resolves.toBe(false);
  });

  // 21 RED: not a function on main
  it('looks only for account events of this friend still waiting in the quest outbox', async () => {
    const chain = queryChain({ _id: 'o1' });
    const questOutboxModel = { findOne: jest.fn(() => chain) };
    const { store } = build(1, { questOutboxModel });
    await expect(store.joinPointsUnsettled(FRIEND, session)).resolves.toBe(
      true,
    );
    expect(questOutboxModel.findOne).toHaveBeenCalledWith({
      source_type: 'account_registration',
      aggregate_id: FRIEND,
      status: { $in: ['pending', 'leased', 'retryable'] },
    });
    expect(chain.session).toHaveBeenCalledWith(session);
  });

  // 22 RED: not a function on main
  it('answers no when nothing for the friend is waiting', async () => {
    const questOutboxModel = { findOne: jest.fn(() => queryChain(null)) };
    const { store } = build(1, { questOutboxModel });
    await expect(store.joinPointsUnsettled(FRIEND, session)).resolves.toBe(
      false,
    );
  });
});

describe('ReferralAttributionRepairService join-points brake (#2608 D17)', () => {
  const KEY = 'REFERRAL_REPAIR_JOIN_POINTS_ENABLED';
  const saved = process.env[KEY];
  afterEach(() => {
    if (saved === undefined) delete process.env[KEY];
    else process.env[KEY] = saved;
  });

  function contextOf() {
    const service = new ReferralAttributionRepairService(
      { store: () => ({}) } as never,
      {
        rewardSettings: jest.fn(async () => ({ inviter_max_conversions: 10 })),
      } as never,
    );
    return (
      service as unknown as {
        context(): Promise<{
          queueJoinPoints: boolean;
          maxConversions: number;
        }>;
      }
    ).context();
  }

  // 23 RED: context() has no queueJoinPoints on main
  it('reads the brake on every request: unset is on, the literal false is off', async () => {
    delete process.env[KEY];
    await expect(contextOf()).resolves.toMatchObject({
      queueJoinPoints: true,
      maxConversions: 10,
    });
    process.env[KEY] = 'false';
    await expect(contextOf()).resolves.toMatchObject({
      queueJoinPoints: false,
    });
  });
});
