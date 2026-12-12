import { Types } from 'mongoose';

import { REFERRAL_CHAIN_WALK_LIMIT } from './referral-chain';
import { NO_INVITER_YET } from './referral-claim-settle';
import {
  INVITATION_SCAN_LIMIT,
  reconcileReferralAttribution,
} from './referral-reconcile';

const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801115');
const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801999');
const NOW = new Date('2026-09-17T04:00:00.000Z');
/** When the friend's account was created: just after they opened the link. */
const JOINED = new Date('2026-09-10T00:00:00.000Z');

const VISITS = [
  {
    converted_at: new Date('2026-09-10T00:00:00.000Z'),
    converted_user_id: FRIEND,
    first_seen_at: new Date('2026-09-09T23:50:00.000Z'),
    last_seen_at: new Date('2026-09-09T23:50:00.000Z'),
    referral_code: 'K7M2QX',
  },
];

/**
 * The chain-walk read (#2608): `referred_by` per member, from `chain`. A
 * member missing from it has no inviter, so by default every walk tops out.
 */
function nobodyAbove(chain: Record<string, string> = {}) {
  return jest.fn((id: unknown) => ({
    select: () => ({
      lean: () => ({
        exec: () =>
          Promise.resolve(
            chain[String(id)] ? { referred_by: chain[String(id)] } : null,
          ),
      }),
    }),
  }));
}

function deps(over: Record<string, unknown> = {}) {
  return {
    claimModel: { create: jest.fn().mockResolvedValue({}) },
    questOutboxModel: { updateOne: jest.fn().mockResolvedValue({}) },
    resolveCode: jest.fn().mockResolvedValue(INVITER.toHexString()),
    userModel: {
      findById: nobodyAbove(),
      find: jest.fn().mockReturnValue({
        limit: () => ({
          lean: () => ({
            exec: () =>
              Promise.resolve([
                { _id: FRIEND, createdAt: JOINED, referred_by: '' },
              ]),
          }),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
    visitModel: {
      find: jest.fn().mockReturnValue({
        lean: () => ({ exec: () => Promise.resolve(VISITS) }),
        limit: () => ({
          lean: () => ({ exec: () => Promise.resolve(VISITS) }),
        }),
      }),
    },
    ...over,
  };
}

describe('referral reconciliation', () => {
  /*
   * The whole reason this exists. A friend whose phone forgot the link, while
   * our own funnel remembered it, is credited without anybody filing anything.
   */
  it('given a friend with no inviter and a route row > then the inviter is credited', async () => {
    const d = deps();

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
    expect(summary).toMatchObject({ credited: 1, examined: 1 });
  });

  /*
   * The evidence has to travel with the credit or the owner's "proven vs
   * trusted" split is unreadable the moment it matters.
   */
  it('given a route credit > then the audit row records the evidence', async () => {
    const d = deps();

    await reconcileReferralAttribution(d, { apply: true, now: NOW });

    expect(d.claimModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        decided_by: 'auto',
        evidence: 'route',
        status: 'approved',
      }),
    );
  });

  /*
   * A dry run must be readable before it is trusted with money. Nothing may be
   * written until somebody has seen what it would do.
   */
  it('given a dry run > then it reports the same work and writes nothing', async () => {
    const d = deps();

    const summary = await reconcileReferralAttribution(d, {
      apply: false,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 1, credited: 0, examined: 1 });
  });

  it('given a code that resolves to nobody > then nothing is credited', async () => {
    const d = deps({ resolveCode: jest.fn().mockResolvedValue(null) });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, unknownCode: 1 });
  });

  /*
   * Somebody opening their own invite link is a real thing people do, and
   * crediting it would let anyone earn a share of their own cashback.
   */
  it('given the code resolves to the friend themselves > then it refuses', async () => {
    const d = deps({
      resolveCode: jest.fn().mockResolvedValue(FRIEND.toHexString()),
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, selfReferral: 1 });
  });

  /*
   * The member write carries the condition in its own filter, so a friend who
   * gained an inviter between the read and the write is left alone rather than
   * overwritten — the same invariant the operator queue has always had.
   */
  it('given the friend gained an inviter mid-run > then nothing is overwritten', async () => {
    const d = deps({
      userModel: {
        findById: nobodyAbove(),
        find: jest.fn().mockReturnValue({
          limit: () => ({
            lean: () => ({
              exec: () =>
                Promise.resolve([
                  { _id: FRIEND, createdAt: JOINED, referred_by: '' },
                ]),
            }),
          }),
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ alreadyReferred: 1, credited: 0 });
  });

  it('given a friend with no route at all > then they are left alone', async () => {
    const d = deps({
      visitModel: {
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: () => Promise.resolve([]) }),
          limit: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
        }),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    /*
     * `examined` is 0 rather than 1 on purpose, changed 19 September. The pass
     * now starts from the invitation records, so a member we hold no invitation
     * for is never picked up in the first place — which is the entire point of
     * the change. What the test is really guarding is unchanged: nobody without
     * evidence is ever credited.
     */
    expect(summary).toMatchObject({ credited: 0, examined: 0, creditable: 0 });
  });
});

describe('referral reconciliation > reaching everybody it could fix', () => {
  /*
   * The cap used to be a lottery. It read "every member with no inviter",
   * which is nearly every member we have, took the first 500 of them in no
   * particular order, and stopped.
   *
   * Members who were never invited by anybody never change, so they sat in
   * that first 500 for good and the whole nightly budget went on them. A
   * friend whose invitation we actually hold, but who happened to fall
   * further down the list, was never examined — not that night, and not any
   * night after.
   *
   * So the pass starts from the evidence instead: the members we hold an
   * invitation record for. That list is small, it is the only list that can
   * produce a credit, and it fits inside the budget many times over.
   */
  it('given the invited friend sits past the first five hundred un-credited members > then they are still credited', async () => {
    const decoys = Array.from({ length: 500 }, (_, i) => ({
      _id: new Types.ObjectId(),
      referred_by: '',
      note: `member ${i} nobody ever invited`,
    }));
    const everyone = [
      ...decoys,
      { _id: FRIEND, createdAt: JOINED, referred_by: '' },
    ];

    const d = deps({
      /*
       * Only the real friend has an invitation on record. The decoys are
       * members nobody ever invited, which is what makes them decoys — a fake
       * that handed every member a route row would prove nothing.
       */
      visitModel: {
        find: jest.fn((filter: Record<string, unknown>) => {
          const wanted = (filter as { converted_user_id?: unknown })
            .converted_user_id;
          const rows =
            wanted && String(wanted) !== String(FRIEND)
              ? typeof wanted === 'object' && wanted !== null && '$ne' in wanted
                ? VISITS
                : []
              : VISITS;
          return {
            lean: () => ({ exec: () => Promise.resolve(rows) }),
            limit: () => ({
              lean: () => ({ exec: () => Promise.resolve(rows) }),
            }),
          };
        }),
      },
      userModel: {
        findById: nobodyAbove(),
        find: jest.fn((filter: Record<string, unknown>) => {
          const scoped = (filter as { _id?: { $in?: unknown[] } })._id?.$in;
          const rows = scoped
            ? everyone.filter((u) =>
                scoped.some((id) => String(id) === String(u._id)),
              )
            : everyone;
          return {
            limit: (n: number) => ({
              lean: () => ({ exec: () => Promise.resolve(rows.slice(0, n)) }),
            }),
          };
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(summary.credited).toBe(1);
    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
  });
});

describe('referral reconciliation > the cap says when it is reached', () => {
  /*
   * The bug this whole change exists to fix was a cap nobody could see. A
   * second invisible cap would be the same mistake wearing a different hat, so
   * when the invitation scan fills up, the summary says so and the nightly log
   * carries it.
   */
  it('given more invitation records than one pass reads > then the summary reports the cap was hit', async () => {
    const rows = Array.from({ length: INVITATION_SCAN_LIMIT }, () => ({
      converted_at: NOW,
      converted_user_id: new Types.ObjectId(),
      referral_code: 'K7M2QX',
    }));

    const summary = await reconcileReferralAttribution(
      deps({
        visitModel: {
          find: jest.fn().mockReturnValue({
            lean: () => ({ exec: () => Promise.resolve(rows) }),
            limit: () => ({
              lean: () => ({ exec: () => Promise.resolve(rows) }),
            }),
          }),
        },
      }),
      { now: NOW },
    );

    expect(summary.invitationScanCapped).toBe(true);
  });
});

describe('referral reconciliation > the rescued invitation earns points too', () => {
  /*
   * A repaired invitation used to pay the inviter cash and nothing else. The
   * bonus engine reads `referred_by` at the friend's next purchase, so the
   * money arrived — but the join points never did, because those settle from
   * an outbox row written at sign-up, and at sign-up this friend had no
   * inviter on record.
   *
   * Two inviters who did exactly the same thing ended up with different quest
   * scores, purely because one friend's invitation went missing on the way in.
   *
   * The same shape already fixes this on the other rescue door — the one that
   * fires when a friend verifies a phone later — so this copies it rather than
   * inventing a second mechanism.
   */
  it('given an inviter is credited > then the join points are queued for them as well', async () => {
    const d = deps();

    await reconcileReferralAttribution(d, { apply: true, now: NOW });

    expect(d.questOutboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ source_type: 'account_registration' }),
      {
        $setOnInsert: expect.objectContaining({
          source_type: 'account_registration',
          aggregate_id: FRIEND.toHexString(),
          payload: expect.objectContaining({
            user_id: FRIEND.toHexString(),
            referrer_id: INVITER.toHexString(),
          }),
          status: 'pending',
        }),
      },
      { upsert: true },
    );
  });

  it('given nobody was credited > then no points are queued', async () => {
    const d = deps();

    await reconcileReferralAttribution(d, { apply: false, now: NOW });

    expect(d.questOutboxModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * The credit is the thing that matters. A queue that will not take the row
   * must not undo a repair that already succeeded, and it must not take the
   * nightly pass down with it either.
   */
  it('given the queue refuses the row > then the credit still stands', async () => {
    const d = deps({
      questOutboxModel: {
        updateOne: jest.fn().mockRejectedValue(new Error('queue is down')),
      },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(summary.credited).toBe(1);
  });
});

describe('referral reconciliation > only invitations opened before the account existed', () => {
  function friendWithVisits(
    friend: Record<string, unknown>,
    visits: Record<string, unknown>[],
  ) {
    return deps({
      userModel: {
        findById: nobodyAbove(),
        find: jest.fn().mockReturnValue({
          limit: () => ({
            lean: () => ({ exec: () => Promise.resolve([friend]) }),
          }),
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
      visitModel: {
        find: jest.fn().mockReturnValue({
          lean: () => ({ exec: () => Promise.resolve(visits) }),
          limit: () => ({
            lean: () => ({ exec: () => Promise.resolve(visits) }),
          }),
        }),
      },
    });
  }

  /*
   * An invitation can only have brought in somebody who was not yet a member.
   * A link opened after the account was created — an existing member tapping
   * a friend's share — says who they clicked, not who invited them, and the
   * app never lets a signed-in member adopt a pending invite. Rows like that
   * were converted by earlier sign-ins and refreshes, so they are already in
   * the collection; the reconcile has to refuse them itself.
   */
  it('given one link opened before joining and a later one opened after > then only the earlier inviter is credited', async () => {
    const d = friendWithVisits(
      { _id: FRIEND, createdAt: JOINED, referred_by: '' },
      [
        VISITS[0],
        {
          converted_at: new Date('2026-09-15T00:00:00.000Z'),
          converted_user_id: FRIEND,
          first_seen_at: new Date('2026-09-14T00:00:00.000Z'),
          last_seen_at: new Date('2026-09-14T00:00:00.000Z'),
          referral_code: 'LATEONE',
        },
      ],
    );

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.resolveCode).toHaveBeenCalledWith('K7M2QX');
    expect(d.resolveCode).not.toHaveBeenCalledWith('LATEONE');
    expect(summary).toMatchObject({ creditable: 1, credited: 1 });
  });

  it('given every link was opened after joining > then nobody is credited', async () => {
    const d = friendWithVisits(
      { _id: FRIEND, createdAt: JOINED, referred_by: '' },
      [
        {
          converted_at: new Date('2026-09-15T00:00:00.000Z'),
          converted_user_id: FRIEND,
          first_seen_at: new Date('2026-09-14T00:00:00.000Z'),
          last_seen_at: new Date('2026-09-14T00:00:00.000Z'),
          referral_code: 'LATEONE',
        },
      ],
    );

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.resolveCode).not.toHaveBeenCalled();
    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 0, credited: 0, examined: 1 });
  });

  /*
   * Without a creation time there is no telling a new friend from a member of
   * five years, so the friend is left for the operator queue rather than
   * credited on a guess.
   */
  it('given the account has no creation time > then nobody is credited', async () => {
    const d = friendWithVisits({ _id: FRIEND, referred_by: '' }, VISITS);

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 0, credited: 0, examined: 1 });
  });
});

/*
 * #2608 — the nightly matcher writes `referred_by` like every other door, so
 * it walks the same chain. A friend whose recorded route names somebody they
 * themselves invited (they shared a link back, or opened the other's while
 * already a member of record) must not become that person's friend: the two
 * would each be the other's inviter and both would earn.
 */
describe('referral reconciliation > never records a loop', () => {
  const MIDDLE = '6a78a0fa0b79a708a0801555';

  function loopDeps(chain: Record<string, string>) {
    const d = deps();
    (d.userModel as Record<string, unknown>).findById = nobodyAbove(chain);
    return d;
  }

  it('given the route names somebody the friend invited > then nothing is credited', async () => {
    const d = loopDeps({ [INVITER.toHexString()]: FRIEND.toHexString() });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(d.questOutboxModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({
      credited: 0,
      creditable: 0,
      referralCycle: 1,
    });
  });

  it('given the loop runs through somebody in between > then nothing is credited', async () => {
    const d = loopDeps({
      [INVITER.toHexString()]: MIDDLE,
      [MIDDLE]: FRIEND.toHexString(),
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, referralCycle: 1 });
  });

  /* The report-only run must count the same refusal, or it overstates. */
  it('given a dry run > then the loop is counted and not reported as creditable', async () => {
    const d = loopDeps({ [INVITER.toHexString()]: FRIEND.toHexString() });

    const summary = await reconcileReferralAttribution(d, {
      apply: false,
      now: NOW,
    });

    expect(summary).toMatchObject({ creditable: 0, referralCycle: 1 });
  });

  it('given the inviter chain is longer than the walk limit > then it is refused (fail closed)', async () => {
    const ids = Array.from(
      { length: REFERRAL_CHAIN_WALK_LIMIT + 5 },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    const chain: Record<string, string> = {
      [INVITER.toHexString()]: ids[0],
    };
    ids.forEach((id, i) => {
      if (ids[i + 1]) chain[id] = ids[i + 1];
    });
    const d = loopDeps(chain);

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, referralCycle: 1 });
  });

  /*
   * The opposite write landing between the walk and this one: the matcher's
   * write re-walks, takes its own value back, and queues and records nothing.
   */
  it('given a loop appears beside the write > then it is taken back', async () => {
    const chain: Record<string, string> = {};
    const d = loopDeps(chain);
    d.userModel.updateOne = jest.fn((filter: Record<string, unknown>) => {
      if (filter.$or) chain[INVITER.toHexString()] = FRIEND.toHexString();
      return Promise.resolve({ modifiedCount: 1 });
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenLastCalledWith(
      { _id: FRIEND, referred_by: INVITER.toHexString() },
      { $unset: { referred_by: '' } },
    );
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(d.questOutboxModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ credited: 0, referralCycle: 1 });
  });

  it('given an ordinary chain above the inviter > then the friend is still credited', async () => {
    const d = loopDeps({ [INVITER.toHexString()]: MIDDLE });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(summary).toMatchObject({ credited: 1, referralCycle: 0 });
  });
});

/*
 * The loop guard follows merges (#9000), so a merge pointer it cannot follow
 * (a value that is not an account id, a merge that loops, one too deep to walk,
 * an account that is gone) refuses that friend, as a loop does. It must not
 * end the pass. The nightly job reads its candidates in the same order every
 * night, so a pass that stopped on the first broken link would stop on it
 * every night, and every friend after it, and the forward funnel after them,
 * would wait until somebody repaired the link by hand.
 */
describe('referral reconciliation > a broken merge link refuses one friend, not the pass', () => {
  const STUCK_FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801116');
  const STUCK_INVITER = '6a78a0fa0b79a708a0801998';
  const MERGED_AWAY = '6a78a0fa0b79a708a0801997';

  /** The walk's rows by id: `_id`, `referred_by` and the merge pointer. */
  function rowsAbove(rows: Record<string, Record<string, unknown>>) {
    return jest.fn((id: unknown) => ({
      select: () => ({
        lean: () => ({
          exec: () => Promise.resolve(rows[String(id)] ?? null),
        }),
      }),
    }));
  }

  /** The stuck inviter's own inviter, merged into something that is no account. */
  function brokenAboveStuckInviter(): Record<string, Record<string, unknown>> {
    return {
      [STUCK_INVITER]: { _id: STUCK_INVITER, referred_by: MERGED_AWAY },
      [MERGED_AWAY]: {
        _id: MERGED_AWAY,
        merged_into_user_id: 'not-an-account',
      },
    };
  }

  /**
   * Two friends, the stuck one first. By default its inviter was invited by
   * an account whose merge pointer is not an account id; `rows` replaces the
   * walk's rows, read as they stand at each read.
   */
  function twoFriends(
    rows: Record<string, Record<string, unknown>> = brokenAboveStuckInviter(),
  ) {
    const stuckVisits = [
      {
        ...VISITS[0],
        converted_user_id: STUCK_FRIEND,
        referral_code: 'B7M2QX',
      },
    ];
    const visitsFor = (wanted: unknown) => {
      if (String(wanted) === String(STUCK_FRIEND)) return stuckVisits;
      if (String(wanted) === String(FRIEND)) return VISITS;
      return [...stuckVisits, ...VISITS];
    };
    return deps({
      resolveCode: jest.fn((code: string) =>
        Promise.resolve(
          code === 'B7M2QX' ? STUCK_INVITER : INVITER.toHexString(),
        ),
      ),
      userModel: {
        findById: rowsAbove(rows),
        find: jest.fn().mockReturnValue({
          limit: () => ({
            lean: () => ({
              exec: () =>
                Promise.resolve([
                  { _id: STUCK_FRIEND, createdAt: JOINED, referred_by: '' },
                  { _id: FRIEND, createdAt: JOINED, referred_by: '' },
                ]),
            }),
          }),
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
      visitModel: {
        find: jest.fn((filter: Record<string, unknown>) => {
          const found = visitsFor(filter.converted_user_id);
          return {
            lean: () => ({ exec: () => Promise.resolve(found) }),
            limit: () => ({
              lean: () => ({ exec: () => Promise.resolve(found) }),
            }),
          };
        }),
      },
    });
  }

  it('given the first friend is stuck on a broken merge link > then only that friend is refused and the next is credited', async () => {
    const d = twoFriends();

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenCalledTimes(1);
    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
    expect(d.claimModel.create).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({
      examined: 2,
      creditable: 1,
      credited: 1,
      mergeUnresolved: 1,
      referralCycle: 0,
    });
  });

  /* The report-only run must reach the same friends and count the same refusal. */
  it('given a dry run > then the broken link is counted and the rest are still reported', async () => {
    const d = twoFriends();

    const summary = await reconcileReferralAttribution(d, {
      apply: false,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({
      examined: 2,
      creditable: 1,
      credited: 0,
      mergeUnresolved: 1,
    });
  });

  /*
   * The link breaks between the walk and the write: the write re-walks, cannot
   * follow the link, takes its own value back, and the pass goes on to the
   * next friend, whose chain is clear (CodeRabbit, #9003: with one friend a
   * pass that stopped here would read the same).
   */
  it('given the link breaks beside the write > then the write is taken back and the next friend is still credited', async () => {
    const rows: Record<string, Record<string, unknown>> = {};
    const d = twoFriends(rows);
    d.userModel.updateOne = jest.fn((filter: Record<string, unknown>) => {
      if (filter.$or && String(filter._id) === String(STUCK_FRIEND)) {
        Object.assign(rows, brokenAboveStuckInviter());
      }
      return Promise.resolve({ modifiedCount: 1 });
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    // The stuck friend's write, then its take-back, then the next friend.
    expect(d.userModel.updateOne).toHaveBeenCalledTimes(3);
    expect(d.userModel.updateOne).toHaveBeenNthCalledWith(
      2,
      { _id: STUCK_FRIEND, referred_by: STUCK_INVITER },
      { $unset: { referred_by: '' } },
    );
    expect(d.userModel.updateOne).toHaveBeenLastCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
    // Only the next friend is recorded and queued.
    expect(d.claimModel.create).toHaveBeenCalledTimes(1);
    expect(d.claimModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ claimant_id: FRIEND }),
    );
    expect(d.questOutboxModel.updateOne).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({
      examined: 2,
      creditable: 2,
      credited: 1,
      mergeUnresolved: 1,
      referralCycle: 0,
    });
  });

  /* Only the broken link is contained. A failed read still ends the pass. */
  it('given any other read failure > then the pass still stops', async () => {
    const d = deps();
    (d.userModel as Record<string, unknown>).findById = jest.fn(() => ({
      select: () => ({
        lean: () => ({
          exec: () => Promise.reject(new Error('connection reset')),
        }),
      }),
    }));

    await expect(
      reconcileReferralAttribution(d, { apply: true, now: NOW }),
    ).rejects.toThrow('connection reset');
    expect(d.userModel.updateOne).not.toHaveBeenCalled();
  });

  /* The same holds after the write: taken back, then the pass stops. */
  it('given any other read failure beside the write > then the write is taken back and the pass still stops', async () => {
    let written = false;
    const d = deps();
    (d.userModel as Record<string, unknown>).findById = jest.fn(() => ({
      select: () => ({
        lean: () => ({
          exec: () =>
            written
              ? Promise.reject(new Error('connection reset'))
              : Promise.resolve(null),
        }),
      }),
    }));
    d.userModel.updateOne = jest.fn((filter: Record<string, unknown>) => {
      if (filter.$or) written = true;
      return Promise.resolve({ modifiedCount: 1 });
    });

    await expect(
      reconcileReferralAttribution(d, { apply: true, now: NOW }),
    ).rejects.toThrow('connection reset');
    expect(d.userModel.updateOne).toHaveBeenLastCalledWith(
      { _id: FRIEND, referred_by: INVITER.toHexString() },
      { $unset: { referred_by: '' } },
    );
  });
});

/*
 * #9000 (CodeRabbit on #9003, round 3): a friend whose own account was
 * merged into another one. The walk follows each inviter it reads through
 * merges before comparing it with the friend, so it never meets a closed
 * friend: a loop back through one read as clear, and the pass wrote onto the
 * closed row and queued join points. A closed account is no friend still
 * missing an inviter. The read leaves them out before the pass's limit
 * (round 4: nothing is ever written to one, so they would hold the same
 * places every night), and one that still arrives is counted as examined
 * and left, like a friend with no link opened before joining.
 */
describe('referral reconciliation > a friend whose account was merged into another one', () => {
  const KEPT = '6a78a0fa0b79a708a0801333';

  /** The walk's rows by id: `_id`, `referred_by` and the merge pointer. */
  function rowsById(rows: Record<string, Record<string, unknown>>) {
    return jest.fn((id: unknown) => ({
      select: () => ({
        lean: () => ({
          exec: () => Promise.resolve(rows[String(id)] ?? null),
        }),
      }),
    }));
  }

  /** The friend the pass reads, with `pointer` as its stored merge pointer. */
  function friendHolding(
    pointer: unknown,
    rows: Record<string, Record<string, unknown>> = {},
  ) {
    const d = deps();
    Object.assign(d.userModel, {
      findById: rowsById(rows),
      find: jest.fn().mockReturnValue({
        limit: () => ({
          lean: () => ({
            exec: () =>
              Promise.resolve([
                {
                  _id: FRIEND,
                  createdAt: JOINED,
                  referred_by: '',
                  merged_into_user_id: pointer,
                },
              ]),
          }),
        }),
      }),
    });
    return d;
  }

  it.each([
    ['an account id', new Types.ObjectId(KEPT)],
    ['a pointer that is not an account id', 'not-an-account'],
    ['an empty pointer', ''],
  ])(
    'given the friend holds a merge pointer (%s) > then nothing is credited or written',
    async (_label, pointer) => {
      const d = friendHolding(pointer);

      const summary = await reconcileReferralAttribution(d, {
        apply: true,
        now: NOW,
      });

      expect(d.userModel.updateOne).not.toHaveBeenCalled();
      expect(d.claimModel.create).not.toHaveBeenCalled();
      expect(d.questOutboxModel.updateOne).not.toHaveBeenCalled();
      expect(summary).toMatchObject({
        examined: 1,
        creditable: 0,
        credited: 0,
      });
    },
  );

  /* CodeRabbit's case: the inviter's own inviter is the closed friend. */
  it('given the inviter was invited by the closed friend > then nothing is written', async () => {
    const friend = FRIEND.toHexString();
    const inviter = INVITER.toHexString();
    const d = friendHolding(new Types.ObjectId(KEPT), {
      [inviter]: { _id: inviter, referred_by: friend },
      [friend]: { _id: friend, merged_into_user_id: new Types.ObjectId(KEPT) },
      [KEPT]: { _id: KEPT },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.questOutboxModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ examined: 1, creditable: 0, credited: 0 });
  });

  it('given any pass > then the read leaves closed friends out before the limit', async () => {
    const d = friendHolding(null);

    await reconcileReferralAttribution(d, { apply: false, now: NOW });

    expect(d.userModel.find).toHaveBeenCalledTimes(1);
    // Spelled out, not imported: CI runs no real MongoDB, so this pin is what
    // keeps the array guard there (referral-reconcile.merged-window.mongo.spec).
    expect(d.userModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: NO_INVITER_YET,
        merged_into_user_id: { $eq: null, $not: { $type: 'array' } },
      }),
    );
  });

  it('given a stored null pointer > then the friend is still credited', async () => {
    const d = friendHolding(null);

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: INVITER.toHexString() } },
    );
    expect(summary).toMatchObject({ examined: 1, credited: 1 });
  });
});

/*
 * #9096: the code a friend opened belongs to an account that was merged into
 * another one. That account is the inviter now: the loop guard walks from
 * it, and the write, the audit row and the join points name it, never the
 * closed account. A merge link that cannot be followed refuses this friend
 * and is counted, like one above the inviter (#9000).
 */
describe('referral reconciliation > a code owner whose account was merged into another one (#9096)', () => {
  const CLOSED = '6a78a0fa0b79a708a0801996';
  const KEPT = '6a78a0fa0b79a708a0801334';
  const friend = FRIEND.toHexString();

  /** The code resolves to CLOSED; the walk's rows by id. */
  function ownerMerged(rows: Record<string, Record<string, unknown>>) {
    const d = deps({ resolveCode: jest.fn().mockResolvedValue(CLOSED) });
    Object.assign(d.userModel, {
      findById: jest.fn((id: unknown) => ({
        select: () => ({
          lean: () => ({
            exec: () => Promise.resolve(rows[String(id)] ?? null),
          }),
        }),
      })),
    });
    return d;
  }

  it('given an apply run > then the friend, the audit row and the join points name the kept account', async () => {
    const d = ownerMerged({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: new Types.ObjectId(KEPT) },
      [KEPT]: { _id: KEPT },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).toHaveBeenCalledTimes(1);
    expect(d.userModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: FRIEND }),
      { $set: { referred_by: KEPT } },
    );
    expect(d.claimModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        inviter_id: new Types.ObjectId(KEPT),
        referral_code: 'K7M2QX',
      }),
    );
    expect(d.questOutboxModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      {
        $setOnInsert: expect.objectContaining({
          payload: expect.objectContaining({ referrer_id: KEPT }),
        }),
      },
      { upsert: true },
    );
    expect(summary).toMatchObject({ creditable: 1, credited: 1 });
  });

  it('given the kept account was invited by the friend > then it is a loop, and nothing is written', async () => {
    const d = ownerMerged({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: new Types.ObjectId(KEPT) },
      [KEPT]: { _id: KEPT, referred_by: friend },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 0, referralCycle: 1 });
  });

  it('given the code owner was merged into the friend > then it is a self-referral, and nothing is written', async () => {
    const d = ownerMerged({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: FRIEND },
      [friend]: { _id: friend },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 0, selfReferral: 1 });
  });

  it("given the code owner's merge link cannot be followed > then that friend is counted, and nothing is written", async () => {
    const d = ownerMerged({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: 'not-an-account' },
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(d.userModel.updateOne).not.toHaveBeenCalled();
    expect(d.claimModel.create).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ creditable: 0, mergeUnresolved: 1 });
  });

  /*
   * CodeRabbit on #9169: the kept-account lookup and the loop walk read
   * through the same rows, so each account is read once to decide, as
   * before the lookup existed. The write's own re-walk still reads afresh.
   * The recorded MongoDB commands of `referral-reconcile` 04 hold the same
   * order on a real server.
   */
  function readsAroundTheWrite(userModel: {
    findById: jest.Mock;
    updateOne: jest.Mock;
  }) {
    const [write = Infinity] = userModel.updateOne.mock.invocationCallOrder;
    const order = userModel.findById.mock.invocationCallOrder;
    return userModel.findById.mock.calls.map(([id]: [unknown], i: number) => [
      String(id),
      order[i] < write ? 'before' : 'after',
    ]);
  }

  it('given an owner nobody merged > then the owner is read once before the write, and once by the re-walk after it', async () => {
    const d = deps();
    const owner = INVITER.toHexString();

    await reconcileReferralAttribution(d, { apply: true, now: NOW });

    expect(readsAroundTheWrite(d.userModel)).toEqual([
      [owner, 'before'],
      [owner, 'after'],
    ]);
  });

  it('given a friend who opened their own code > then it is a self-referral, and nobody is read', async () => {
    const d = deps({
      resolveCode: jest.fn().mockResolvedValue(FRIEND.toHexString()),
    });

    const summary = await reconcileReferralAttribution(d, {
      apply: true,
      now: NOW,
    });

    expect(readsAroundTheWrite(d.userModel)).toEqual([]);
    expect(summary).toMatchObject({ creditable: 0, selfReferral: 1 });
  });

  it('given a merged owner in a dry run > then the closed and the kept account are each read once', async () => {
    const d = ownerMerged({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: new Types.ObjectId(KEPT) },
      [KEPT]: { _id: KEPT },
    });

    await reconcileReferralAttribution(d, { apply: false, now: NOW });

    expect(readsAroundTheWrite(d.userModel)).toEqual([
      [CLOSED, 'before'],
      [KEPT, 'before'],
    ]);
  });
});
