import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import {
  applyAttributionRepair,
  hashRepairRecord,
  previewAttributionRepair,
  repairQueuesJoinPoints,
  undoAttributionRepair,
  verifyRepairChain,
  type AttributionRepairStore,
  type RepairRecord,
} from './referral-attribution-repair';

/**
 * #2608 — repairing who invited whom.
 *
 * The owner's ruling on the ticket (2026-09-14): the only repair is ADDING a
 * missing inviter. A friend is never moved from one inviter to another, and
 * never has an inviter removed. So this tool refuses when an inviter is
 * already recorded, and refuses outright when rewards have already been
 * credited for the friend — it must never move money, silently or otherwise.
 *
 * Undo exists for the operator's own mistake, and only while the repaired
 * inviter has not been paid anything for this friend.
 */

const FRIEND = '507f1f77bcf86cd799439022';
const INVITER = '507f1f77bcf86cd799439011';
const OTHER = '507f1f77bcf86cd799439033';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const NOW = new Date('2026-09-28T03:00:00.000Z');
/** The same operator with the role claim a Super Admin session carries (D17). */
const SUPERADMIN = { ...ACTOR, role: 'superadmin' };
/** The session the in-memory transaction hands its callback. */
const TXN = { txn: 'memory' };

/** One queued join-points row: the shared rescue row is keyed by friend. */
type QueuedJoinPoints = {
  friendId: string;
  inviterId: string;
  occurredAt: Date;
  session: unknown;
};

type UserRow = {
  _id: string;
  referred_by?: string | null;
  username?: string;
  /** The merge pointer as the store read it, raw (#9096). */
  merged_into_user_id?: unknown;
};
type Payout = { referee: string; referrer: string; bonus: number };

/** An in-memory store with the same atomicity Mongo gives each write. */
function memoryStore(init: {
  users: UserRow[];
  payouts?: Payout[];
  failActivity?: boolean;
  failQueue?: boolean;
}) {
  const users = new Map(init.users.map((u) => [u._id, { ...u }]));
  const payouts = [...(init.payouts ?? [])];
  const repairs: RepairRecord[] = [];
  const activity: Record<string, unknown>[] = [];
  const outbox: QueuedJoinPoints[] = [];
  const earned: { friend: string; inviter: string }[] = [];
  const unsettled = new Set<string>();
  const sessions: unknown[] = [];
  let lock: Promise<void> = Promise.resolve();

  const store: AttributionRepairStore = {
    readUser: async (id) => {
      const row = users.get(id);
      return row ? { ...row } : null;
    },
    creditedForFriend: async (friendId, referrerId) => {
      const rows = payouts.filter(
        (p) =>
          p.referee === friendId && (!referrerId || p.referrer === referrerId),
      );
      return {
        count: rows.length,
        total: rows.reduce((sum, p) => sum + p.bonus, 0),
      };
    },
    setInviterIfUnset: async (friendId, inviterId) => {
      const row = users.get(friendId);
      if (!row || (row.referred_by ?? '').trim()) return false;
      row.referred_by = inviterId;
      return true;
    },
    restoreInviterIfStill: async (friendId, expected, previous) => {
      const row = users.get(friendId);
      if (!row || row.referred_by !== expected) return false;
      if (previous) row.referred_by = previous;
      else delete row.referred_by;
      return true;
    },
    lastRepair: async () => repairs[repairs.length - 1] ?? null,
    findRepair: async (id) => repairs.find((r) => r.id === id) ?? null,
    findUndoOf: async (id) => repairs.find((r) => r.reverts === id) ?? null,
    listForFriend: async (friendId) =>
      repairs.filter((r) => r.friend_id === friendId),
    insertRepair: async (doc) => {
      // The unique index on `seq` is what makes the chain fork-proof.
      if (repairs.some((r) => r.seq === doc.seq)) {
        throw Object.assign(new Error('E11000 duplicate key seq'), {
          code: 11000,
        });
      }
      const row = { ...doc, id: `r${doc.seq}` };
      repairs.push(row);
      return row;
    },
    appendActivity: async (input) => {
      if (init.failActivity) throw new Error('activity log down');
      activity.push(input);
    },
    queueJoinPoints: async (friendId, inviterId, occurredAt, session) => {
      if (init.failQueue) throw new Error('outbox down');
      // Insert-only on one event id per friend, like the Mongo upsert.
      if (outbox.some((row) => row.friendId === friendId)) {
        return 'already_queued';
      }
      outbox.push({ friendId, inviterId, occurredAt, session });
      return 'queued';
    },
    questPointsEarned: async (friendId, inviterId, session) => {
      sessions.push(session);
      return earned.some(
        (row) => row.friend === friendId && row.inviter === inviterId,
      );
    },
    joinPointsUnsettled: async (friendId, session) => {
      sessions.push(session);
      return unsettled.has(friendId);
    },
    // A snapshot/restore transaction: any throw rolls every write back.
    // Serialised, as Mongo's write-conflict retry effectively makes two
    // transactions on the same member document.
    transaction: async (fn) => {
      const previous = lock;
      let release!: () => void;
      lock = new Promise<void>((resolve) => (release = resolve));
      await previous;
      const snapshot = {
        users: new Map([...users].map(([k, v]) => [k, { ...v }])),
        repairs: [...repairs],
        activity: [...activity],
        outbox: [...outbox],
      };
      try {
        return await fn(TXN);
      } catch (error) {
        users.clear();
        snapshot.users.forEach((v, k) => users.set(k, v));
        repairs.splice(0, repairs.length, ...snapshot.repairs);
        activity.splice(0, activity.length, ...snapshot.activity);
        outbox.splice(0, outbox.length, ...snapshot.outbox);
        throw error;
      } finally {
        release();
      }
    },
  };
  return {
    store,
    users,
    payouts,
    repairs,
    activity,
    outbox,
    earned,
    unsettled,
    sessions,
  };
}

const people = (friend: Partial<UserRow> = {}): UserRow[] => [
  { _id: FRIEND, username: 'friend', ...friend },
  { _id: INVITER, username: 'inviter' },
  { _id: OTHER, username: 'other' },
];

const ctx = (store: AttributionRepairStore, queueJoinPoints = true) => ({
  store,
  now: () => NOW,
  maxConversions: 10,
  queueJoinPoints,
});

describe('previewAttributionRepair (#2608)', () => {
  it('given a friend with no inviter > shows current attribution and allows the repair', async () => {
    const { store } = memoryStore({ users: people() });

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });

    expect(preview.allowed).toBe(true);
    expect(preview.current_inviter).toBeNull();
    expect(preview.proposed_inviter).toEqual({
      id: INVITER,
      username: 'inviter',
    });
    expect(preview.credited).toEqual({ count: 0, total: 0 });
    expect(preview.effects.pays_now).toBe(0);
    expect(preview.effects.future_paying_conversions).toBe(10);
  });

  it('given an inviter already recorded > blocks: moving a friend is ruled out', async () => {
    const { store } = memoryStore({ users: people({ referred_by: OTHER }) });

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });

    expect(preview.allowed).toBe(false);
    expect(preview.blocked?.code).toBe('inviter_already_recorded');
    expect(preview.current_inviter).toEqual({ id: OTHER, username: 'other' });
  });

  it('given rewards already credited > blocks with the credited amount, never moves money', async () => {
    const { store } = memoryStore({
      users: people({ referred_by: OTHER }),
      payouts: [
        { referee: FRIEND, referrer: OTHER, bonus: 12 },
        { referee: FRIEND, referrer: OTHER, bonus: 30 },
      ],
    });

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });

    expect(preview.allowed).toBe(false);
    expect(preview.blocked?.code).toBe('rewards_already_credited');
    expect(preview.credited).toEqual({ count: 2, total: 42 });
  });

  it('given the friend as their own inviter > refuses a self-referral', async () => {
    const { store } = memoryStore({ users: people() });
    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: FRIEND,
    });
    expect(preview.blocked?.code).toBe('self_referral');
  });

  it('given an inviter invited (directly or up the chain) by the friend > refuses a cycle', async () => {
    const { store, users } = memoryStore({ users: people() });
    users.get(INVITER)!.referred_by = OTHER;
    users.get(OTHER)!.referred_by = FRIEND;

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });
    expect(preview.blocked?.code).toBe('cycle');
  });

  /*
   * FAIL CLOSED (#2608). The guard reads at most 25 members up the proposed
   * inviter's chain. Running out of reads has not shown the repair is
   * loop-free, so it is refused with its own reason rather than allowed.
   */
  it('given an inviter chain longer than the walk limit > refuses rather than allows', async () => {
    const above = Array.from(
      { length: 30 },
      (_, i) => `507f1f77bcf86cd7994${String(i).padStart(5, '0')}`,
    );
    const { store, users } = memoryStore({
      users: [
        ...people(),
        ...above.map((id, i) => ({
          _id: id,
          referred_by: above[i + 1] ?? null,
          username: `m${i}`,
        })),
      ],
    });
    users.get(INVITER)!.referred_by = above[0];

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });
    expect(preview.allowed).toBe(false);
    expect(preview.blocked?.code).toBe('chain_too_deep');
    expect(preview.blocked?.message).toMatch(/25/);
    expect(preview.effects.future_paying_conversions).toBe(0);

    await expect(
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: INVITER,
        reason: 'Support ticket 4411',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by ?? null).toBeNull();
  });

  it('given a long but ordinary inviter chain under the limit > still allows', async () => {
    const above = Array.from(
      { length: 10 },
      (_, i) => `507f1f77bcf86cd7994${String(i).padStart(5, '0')}`,
    );
    const { store, users } = memoryStore({
      users: [
        ...people(),
        ...above.map((id, i) => ({
          _id: id,
          referred_by: above[i + 1] ?? null,
          username: `m${i}`,
        })),
      ],
    });
    users.get(INVITER)!.referred_by = above[0];

    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });
    expect(preview.blocked).toBeNull();
    expect(preview.allowed).toBe(true);
  });

  it('given an unknown inviter or friend > says so', async () => {
    const { store } = memoryStore({ users: people() });
    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: '507f1f77bcf86cd799439099',
    });
    expect(preview.blocked?.code).toBe('inviter_not_found');

    await expect(
      previewAttributionRepair(ctx(store), {
        friendId: '507f1f77bcf86cd799439098',
        inviterId: INVITER,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

/*
 * #9096: merges on the repair. A closed inviter or friend is refused, since
 * the write would name or land on the closed account, and the loop guard
 * follows merges up the proposed inviter's chain, as the claim path does.
 */
describe('previewAttributionRepair and merged accounts (#9096)', () => {
  const KEPT = '507f1f77bcf86cd799439044';
  const CLOSED = '507f1f77bcf86cd799439055';
  const POINTERS: [string, unknown][] = [
    ['an account id', KEPT],
    ['a value that is not an id', 'closed by support'],
    ['an empty string', ''],
  ];

  const world = (friend: Partial<UserRow> = {}) =>
    memoryStore({
      users: [
        ...people(friend),
        { _id: KEPT, username: 'kept' },
        { _id: CLOSED, username: 'closed' },
      ],
    });

  const preview = (store: AttributionRepairStore) =>
    previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });

  const apply = (store: AttributionRepairStore) =>
    applyAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
      reason: 'Support ticket 4411',
      actor: ACTOR,
    });

  it('given an inviter chain that reaches the friend only through a merge > refuses a cycle', async () => {
    const { store, users } = world();
    users.get(INVITER)!.referred_by = CLOSED;
    users.get(CLOSED)!.merged_into_user_id = FRIEND;

    expect((await preview(store)).blocked?.code).toBe('cycle');
    await expect(apply(store)).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by ?? null).toBeNull();
  });

  it('given a merge link up the chain that names no account > refuses rather than allows', async () => {
    const { store, users } = world();
    users.get(INVITER)!.referred_by = CLOSED;
    users.get(CLOSED)!.merged_into_user_id = 'closed by support';

    const shown = await preview(store);
    expect(shown.allowed).toBe(false);
    expect(shown.blocked?.code).toBe('merge_link_unresolved');
    expect(shown.effects.future_paying_conversions).toBe(0);
    await expect(apply(store)).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by ?? null).toBeNull();
  });

  it.each(POINTERS)(
    'given an inviter whose merge pointer holds %s > refuses: the closed account is never recorded',
    async (_label, pointer) => {
      const { store, users } = world();
      users.get(INVITER)!.merged_into_user_id = pointer;

      const shown = await preview(store);
      expect(shown.allowed).toBe(false);
      expect(shown.blocked?.code).toBe('inviter_merged');
      await expect(apply(store)).rejects.toBeInstanceOf(ConflictException);
      expect(users.get(FRIEND)!.referred_by ?? null).toBeNull();
    },
  );

  it.each(POINTERS)(
    'given a friend whose merge pointer holds %s > refuses: the write would land on a closed account',
    async (_label, pointer) => {
      const { store, users } = world({ merged_into_user_id: pointer });

      const shown = await preview(store);
      expect(shown.allowed).toBe(false);
      expect(shown.blocked?.code).toBe('friend_merged');
      await expect(apply(store)).rejects.toBeInstanceOf(ConflictException);
      expect(users.get(FRIEND)!.referred_by ?? null).toBeNull();
    },
  );

  it('given a repair already in place > a retry still answers it after both accounts were merged', async () => {
    const { store, users } = world();
    const first = await apply(store);
    expect(first.status).toBe('applied');
    users.get(INVITER)!.merged_into_user_id = KEPT;
    users.get(FRIEND)!.merged_into_user_id = KEPT;

    await expect(apply(store)).resolves.toMatchObject({
      status: 'already_applied',
      repair: first.repair,
    });
  });
});

describe('applyAttributionRepair (#2608)', () => {
  it('writes the inviter, a hash-chained record and the activity entry', async () => {
    const { store, users, repairs, activity } = memoryStore({
      users: people(),
    });

    const out = await applyAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
      reason: 'Support ticket 4411: link opened on another phone',
      actor: ACTOR,
    });

    expect(out.status).toBe('applied');
    expect(users.get(FRIEND)!.referred_by).toBe(INVITER);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toMatchObject({
      seq: 1,
      action: 'set',
      friend_id: FRIEND,
      from_inviter: null,
      to_inviter: INVITER,
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      reason: 'Support ticket 4411: link opened on another phone',
      prev_hash: null,
    });
    expect(repairs[0].occurred_at).toEqual(NOW);
    expect(repairs[0].hash).toBe(hashRepairRecord(repairs[0]));
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({
      action: 'referral.attribution_repaired',
      entity_type: 'user',
      entity_id: FRIEND,
      actor_id: 'admin-1',
    });
  });

  it('requires a reason', async () => {
    const { store } = memoryStore({ users: people() });
    for (const reason of ['', '   ', 'ok']) {
      await expect(
        applyAttributionRepair(ctx(store), {
          friendId: FRIEND,
          inviterId: INVITER,
          reason,
          actor: ACTOR,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('given a blocked preview > refuses with its message and writes nothing', async () => {
    const { store, users, repairs } = memoryStore({
      users: people({ referred_by: OTHER }),
      payouts: [{ referee: FRIEND, referrer: OTHER, bonus: 5 }],
    });

    await expect(
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: INVITER,
        reason: 'Wrong inviter recorded',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by).toBe(OTHER);
    expect(repairs).toHaveLength(0);
  });

  it('given the same repair twice > the second is a no-op (idempotent)', async () => {
    const { store, repairs, activity } = memoryStore({ users: people() });
    const input = {
      friendId: FRIEND,
      inviterId: INVITER,
      reason: 'Support ticket 4411',
      actor: ACTOR,
    };

    await applyAttributionRepair(ctx(store), input);
    const second = await applyAttributionRepair(ctx(store), input);

    expect(second.status).toBe('already_applied');
    expect(second.repair?.id).toBe(repairs[0].id);
    expect(repairs).toHaveLength(1);
    expect(activity).toHaveLength(1);
  });

  it('given two concurrent repairs for different inviters > exactly one wins', async () => {
    const { store, users, repairs } = memoryStore({ users: people() });

    const results = await Promise.allSettled([
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: INVITER,
        reason: 'Ticket A',
        actor: ACTOR,
      }),
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: OTHER,
        reason: 'Ticket B',
        actor: ACTOR,
      }),
    ]);

    const applied = results.filter(
      (r) => r.status === 'fulfilled' && r.value.status === 'applied',
    );
    expect(applied).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(repairs).toHaveLength(1);
    expect(users.get(FRIEND)!.referred_by).toBe(repairs[0].to_inviter);
  });

  it('given the conditional write loses a race > refuses and leaves no record', async () => {
    const { store, repairs } = memoryStore({ users: people() });
    store.setInviterIfUnset = async () => false;

    await expect(
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: INVITER,
        reason: 'Ticket A',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repairs).toHaveLength(0);
  });

  it('given the activity log fails > rolls the inviter write back', async () => {
    const { store, users, repairs, outbox } = memoryStore({
      users: people(),
      failActivity: true,
    });

    await expect(
      applyAttributionRepair(ctx(store), {
        friendId: FRIEND,
        inviterId: INVITER,
        reason: 'Ticket A',
        actor: ACTOR,
      }),
    ).rejects.toThrow('activity log down');
    expect(users.get(FRIEND)!.referred_by).toBeUndefined();
    expect(repairs).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });
});

describe('previewAttributionRepair join points (#2608 D17)', () => {
  // 1 RED: main says 'Nothing is paid now...' and 'Quest join points are not queued by this repair.'
  it('given an allowed repair > says the join points are queued and when undo stops', async () => {
    const { store } = memoryStore({ users: people() });
    const preview = await previewAttributionRepair(ctx(store), {
      friendId: FRIEND,
      inviterId: INVITER,
    });
    expect(preview.effects.summary).toEqual(
      expect.arrayContaining([
        'No cash is paid now. Purchases already settled are not reopened.',
        'Quest join points are queued for the inviter; the quest rules decide whether they score.',
        'Undo stays possible only until the inviter has a referral bonus or quest points recorded for this friend.',
      ]),
    );
    expect(
      preview.effects.summary.filter((line) => /not queued/.test(line)),
    ).toEqual([]);
  });

  // 2 RED: main's line is 'Quest join points are not queued by this repair.'
  it('given the join-points switch off > the preview says none are queued', async () => {
    const { store } = memoryStore({ users: people() });
    const preview = await previewAttributionRepair(ctx(store, false), {
      friendId: FRIEND,
      inviterId: INVITER,
    });
    expect(preview.effects.summary).toContain(
      'Quest join points are not queued: the repair join-points switch is off.',
    );
    expect(
      preview.effects.summary.filter((line) => /are queued for/.test(line)),
    ).toEqual([]);
  });
});

describe('applyAttributionRepair join points and role (#2608 D17)', () => {
  const input = {
    friendId: FRIEND,
    inviterId: INVITER,
    reason: 'Support ticket 4411',
    actor: ACTOR,
  };

  // 3 RED: main never queues (outbox [], join_points undefined)
  it('queues the inviter join points inside the repair transaction and logs the outcome', async () => {
    const { store, outbox, activity } = memoryStore({ users: people() });
    const out = await applyAttributionRepair(ctx(store), input);
    expect(out.join_points).toBe('queued');
    expect(outbox).toEqual([
      { friendId: FRIEND, inviterId: INVITER, occurredAt: NOW, session: TXN },
    ]);
    expect(activity[0].metadata).toMatchObject({ join_points: 'queued' });
  });

  // 4 RED: join_points undefined on main
  it('given the join-points switch off > records the inviter and queues nothing', async () => {
    const { store, users, outbox, activity } = memoryStore({ users: people() });
    const out = await applyAttributionRepair(ctx(store, false), input);
    expect(out.status).toBe('applied');
    expect(out.join_points).toBe('off');
    expect(users.get(FRIEND)!.referred_by).toBe(INVITER);
    expect(outbox).toEqual([]);
    expect(activity[0].metadata).toMatchObject({ join_points: 'off' });
  });

  // 5 RED: outbox length 0 on main
  it('given the same repair twice > queues the join points once', async () => {
    const { store, outbox } = memoryStore({ users: people() });
    await applyAttributionRepair(ctx(store), input);
    const second = await applyAttributionRepair(ctx(store), input);
    expect(second.status).toBe('already_applied');
    expect(second.join_points).toBeUndefined();
    expect(outbox).toHaveLength(1);
  });

  // 6 RED: join_points undefined on main
  it('given an earlier repair of this friend already queued the shared row > answers already_queued and adds none', async () => {
    const { store, outbox, activity } = memoryStore({ users: people() });
    const first = await applyAttributionRepair(ctx(store), {
      ...input,
      reason: 'Ticket A',
    });
    await undoAttributionRepair(ctx(store), {
      repairId: first.repair.id,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    const second = await applyAttributionRepair(ctx(store), {
      ...input,
      inviterId: OTHER,
      reason: 'Ticket B',
    });
    expect(second.status).toBe('applied');
    expect(second.join_points).toBe('already_queued');
    expect(outbox).toEqual([
      { friendId: FRIEND, inviterId: INVITER, occurredAt: NOW, session: TXN },
    ]);
    expect(activity[2].metadata).toMatchObject({
      join_points: 'already_queued',
    });
  });

  // 7 RED: main resolves (never calls the queue)
  it('given the quest outbox refuses the row > rolls the whole repair back', async () => {
    const { store, users, repairs, activity, outbox } = memoryStore({
      users: people(),
      failQueue: true,
    });
    await expect(applyAttributionRepair(ctx(store), input)).rejects.toThrow(
      'outbox down',
    );
    expect(users.get(FRIEND)!.referred_by).toBeUndefined();
    expect(repairs).toHaveLength(0);
    expect(activity).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });

  // 8 RED: key missing on main
  it('logs the operator role with the repair', async () => {
    const { store, activity } = memoryStore({ users: people() });
    await applyAttributionRepair(ctx(store), { ...input, actor: SUPERADMIN });
    expect(activity[0].metadata).toMatchObject({ actor_role: 'superadmin' });
  });

  // 9 RED: key missing on main (undefined is not null)
  it('logs no role when the session carried none', async () => {
    const { store, activity } = memoryStore({ users: people() });
    await applyAttributionRepair(ctx(store), input);
    expect(activity[0].metadata).toMatchObject({ actor_role: null });
  });
});

describe('undoAttributionRepair (#2608)', () => {
  async function repaired() {
    const mem = memoryStore({ users: people() });
    const out = await applyAttributionRepair(ctx(mem.store), {
      friendId: FRIEND,
      inviterId: INVITER,
      reason: 'Ticket A',
      actor: ACTOR,
    });
    return { ...mem, repairId: out.repair!.id };
  }

  it('restores the previous attribution and chains an undo record', async () => {
    const { store, users, repairs, repairId } = await repaired();

    const out = await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Applied to the wrong member',
      actor: ACTOR,
    });

    expect(out.status).toBe('undone');
    expect(users.get(FRIEND)!.referred_by).toBeUndefined();
    expect(repairs).toHaveLength(2);
    expect(repairs[1]).toMatchObject({
      seq: 2,
      action: 'undo',
      reverts: repairId,
      from_inviter: INVITER,
      to_inviter: null,
      prev_hash: repairs[0].hash,
    });
    expect(verifyRepairChain(repairs)).toEqual({ valid: true });
  });

  it('given the undo repeated > is a no-op', async () => {
    const { store, repairs, repairId } = await repaired();
    const input = { repairId, reason: 'Wrong member', actor: ACTOR };

    await undoAttributionRepair(ctx(store), input);
    const second = await undoAttributionRepair(ctx(store), input);

    expect(second.status).toBe('already_undone');
    expect(repairs).toHaveLength(2);
  });

  it('given the repaired inviter has been paid for this friend > blocks the undo', async () => {
    const { store, users, payouts, repairs, repairId } = await repaired();
    payouts.push({ referee: FRIEND, referrer: INVITER, bonus: 9 });

    await expect(
      undoAttributionRepair(ctx(store), {
        repairId,
        reason: 'Wrong member',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by).toBe(INVITER);
    expect(repairs).toHaveLength(1);
  });

  /*
   * #3484 S2b (L4): the refusal counts every referral bonus on the friend, paid,
   * waiting or voided. It must not call them money credited as points.
   */
  it('names the bonuses as recorded, not as points credited, when it blocks the undo', async () => {
    const { store, payouts, repairId } = await repaired();
    payouts.push({ referee: FRIEND, referrer: INVITER, bonus: 9 });

    const refusal = (await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    }).catch((error: unknown) => error)) as ConflictException;

    const message = JSON.stringify(refusal.getResponse());
    expect(message).toContain('bonus(es) recorded');
    expect(message).not.toContain('points');
  });

  it('given the inviter changed since the repair > refuses rather than clobber it', async () => {
    const { store, users, repairId } = await repaired();
    users.get(FRIEND)!.referred_by = OTHER;

    await expect(
      undoAttributionRepair(ctx(store), {
        repairId,
        reason: 'Wrong member',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(users.get(FRIEND)!.referred_by).toBe(OTHER);
  });

  it('given an unknown repair or an undo record > refuses', async () => {
    const { store, repairs, repairId } = await repaired();
    await expect(
      undoAttributionRepair(ctx(store), {
        repairId: 'nope',
        reason: 'Wrong member',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    await expect(
      undoAttributionRepair(ctx(store), {
        repairId: repairs[1].id,
        reason: 'Undo the undo',
        actor: ACTOR,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // 10 RED: main undoes
  it('given the repaired inviter has quest points recorded for this friend > blocks the undo (#2608 D17)', async () => {
    const { store, users, repairs, earned, repairId } = await repaired();
    earned.push({ friend: FRIEND, inviter: INVITER });
    const refusal = await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'quest_points_earned',
    });
    expect(users.get(FRIEND)!.referred_by).toBe(INVITER);
    expect(repairs).toHaveLength(1);
  });

  // 11 GREEN on main (boundary: the check is scoped to the repaired inviter)
  it('given quest points recorded for a different inviter > still undoes (#2608 D17)', async () => {
    const { store, users, earned, repairId } = await repaired();
    earned.push({ friend: FRIEND, inviter: OTHER });
    const out = await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    expect(out.status).toBe('undone');
    expect(users.get(FRIEND)!.referred_by).toBeUndefined();
  });

  // 12 RED: main's first undo succeeds
  it('given an account event for the friend still waiting in the quest outbox > blocks the undo until it settles (#2608 D17)', async () => {
    const { store, users, repairs, unsettled, repairId } = await repaired();
    unsettled.add(FRIEND);
    const refusal = await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'join_points_unsettled',
    });
    expect(users.get(FRIEND)!.referred_by).toBe(INVITER);
    expect(repairs).toHaveLength(1);

    unsettled.delete(FRIEND);
    const out = await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    expect(out.status).toBe('undone');
  });

  // 13 RED: main asks nothing ([])
  it('asks both quest checks inside the undo transaction (#2608 D17)', async () => {
    const { store, sessions, repairId } = await repaired();
    await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    expect(sessions).toEqual([TXN, TXN]);
  });

  // 14 RED: key missing on main
  it('logs the operator role with the undo (#2608 D17)', async () => {
    const { store, activity, repairId } = await repaired();
    await undoAttributionRepair(ctx(store), {
      repairId,
      reason: 'Wrong member',
      actor: SUPERADMIN,
    });
    expect(activity[1].metadata).toMatchObject({ actor_role: 'superadmin' });
  });
});

describe('verifyRepairChain (#2608)', () => {
  it('detects an edited record and a broken link', async () => {
    const mem = memoryStore({ users: people() });
    const out = await applyAttributionRepair(ctx(mem.store), {
      friendId: FRIEND,
      inviterId: INVITER,
      reason: 'Ticket A',
      actor: ACTOR,
    });
    await undoAttributionRepair(ctx(mem.store), {
      repairId: out.repair!.id,
      reason: 'Wrong member',
      actor: ACTOR,
    });
    expect(verifyRepairChain(mem.repairs)).toEqual({ valid: true });

    const edited = mem.repairs.map((r) => ({ ...r }));
    edited[0].to_inviter = OTHER;
    expect(verifyRepairChain(edited)).toEqual({ valid: false, brokenAt: 1 });

    const relinked = mem.repairs.map((r) => ({ ...r }));
    relinked[1].prev_hash = 'f'.repeat(64);
    relinked[1].hash = hashRepairRecord(relinked[1]);
    expect(verifyRepairChain(relinked)).toEqual({ valid: false, brokenAt: 2 });
  });
});

describe('repairQueuesJoinPoints (#2608 D17 brake)', () => {
  // 15 RED: TypeError, the function does not exist on main
  it('is on unless the variable is the literal string false', () => {
    expect(repairQueuesJoinPoints({})).toBe(true);
    for (const value of ['true', '1', '', 'FALSE', ' false', 'off']) {
      expect({
        value,
        on: repairQueuesJoinPoints({
          REFERRAL_REPAIR_JOIN_POINTS_ENABLED: value,
        }),
      }).toEqual({ value, on: true });
    }
    expect(
      repairQueuesJoinPoints({ REFERRAL_REPAIR_JOIN_POINTS_ENABLED: 'false' }),
    ).toBe(false);
  });
});
