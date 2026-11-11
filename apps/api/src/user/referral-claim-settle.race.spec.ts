import { Types } from 'mongoose';

import {
  type ReferralClaimSettleDeps,
  type ReferralClaimSettleInput,
  settleReferralClaim,
} from './referral-claim-settle';

/**
 * #5225: two decisions on one referral claim at the same moment.
 *
 * `settleReferralClaim` used to write the friend's inviter first, stamp the
 * claim last, and answer "settled" whatever the stamp matched. An Approve
 * racing a Reject could leave the friend with an inviter (and the inviter's
 * join points queued) while the claim read Rejected, and both admins were told
 * their decision stood. The stamp is now the arbiter: a compare-and-set on the
 * status the claim was read in. Only the call that matched it writes the
 * member or queues points; the other answers `not_pending` and writes nothing.
 *
 * The world below is a small in-memory stand-in for the three collections the
 * settle touches. It keeps what the race needs and nothing more: a
 * single-document update checks its filter and writes in one step, as MongoDB
 * does, and every call yields once, so two calls started together take turns.
 * Two helpers pin the interleaving without relying on timing:
 *
 *  - `lineUpReads` holds each read of the claim until every caller has made
 *    it, so all of them see the claim waiting;
 *  - `holdStampOf` parks one admin's stamp until the other call has finished,
 *    which decides who wins.
 *
 * `referral-claim-settle.race.mongo.spec.ts` runs the same race on a real
 * replica set.
 */

type Row = Record<string, unknown>;

const CLAIM_ID = '507f1f77bcf86cd799439044';
const FRIEND = '507f1f77bcf86cd799439022';
const OTHER_FRIEND = '507f1f77bcf86cd799439033';
const INVITER = '507f1f77bcf86cd799439011';
const SOMEBODY_ELSE = '507f1f77bcf86cd799439099';
const ANN = 'ann@gogocash.co';
const BOB = 'bob@gogocash.co';
const NOW = new Date('2026-11-10T09:00:00.000Z');

/** How a Mongo filter reads one field: a null matches an absent field too. */
function sameValue(stored: unknown, wanted: unknown): boolean {
  if (wanted === null) return stored === null || stored === undefined;
  if (stored instanceof Date && wanted instanceof Date) {
    return stored.getTime() === wanted.getTime();
  }
  if (stored instanceof Types.ObjectId || wanted instanceof Types.ObjectId) {
    return String(stored) === String(wanted);
  }
  return stored === wanted;
}

/** The filter shapes the settle uses: equality, `$or` and `$exists`. */
function matches(row: Row | undefined, filter: Row): boolean {
  if (!row) return false;
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === '$or') {
      return (wanted as Row[]).some((branch) => matches(row, branch));
    }
    if (wanted && typeof wanted === 'object' && '$exists' in wanted) {
      const present = key in row && row[key] !== undefined;
      return present === (wanted as { $exists: boolean }).$exists;
    }
    return sameValue(row[key], wanted);
  });
}

function apply(row: Row, update: Row): void {
  Object.assign(row, (update.$set as Row | undefined) ?? {});
  for (const key of Object.keys((update.$unset as Row | undefined) ?? {})) {
    delete row[key];
  }
}

/** Every caller waits here until all `parties` have arrived. */
function lineUp(parties: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fallback = setTimeout(() => open(), 1_000);
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      clearTimeout(fallback);
      open();
    }
    await opened;
  };
}

function makeWorld(seed: { claim: Row; members: Record<string, Row> }) {
  const claims = new Map<string, Row>([
    [String(seed.claim._id), { ...seed.claim }],
  ]);
  // A stored member carries its own `_id`, which every member filter names.
  const members = new Map<string, Row>(
    Object.entries(seed.members).map(([id, row]) => [
      id,
      { _id: new Types.ObjectId(id), ...row },
    ]),
  );
  const outbox = new Map<string, Row>();
  const memberWrites: { filter: Row; update: Row }[] = [];
  const stampGates = new Map<string, Promise<void>>();
  let readLineUp: (() => Promise<void>) | undefined;
  let beforeMemberWrite: (() => void) | undefined;
  let memberWriteError: Error | undefined;
  let putBackError: Error | undefined;
  const warn = jest.fn();
  const turn = () => Promise.resolve();

  const deps: ReferralClaimSettleDeps = {
    claimModel: {
      findOne: (filter) => ({
        lean: () => ({
          exec: async () => {
            const row = claims.get(String(filter._id));
            const seen = row ? { ...row } : null;
            await readLineUp?.();
            return seen;
          },
        }),
      }),
      updateOne: async (filter, update) => {
        // A stamp names the admin it records; a put-back unsets that record.
        const stampedBy = (update.$set as Row | undefined)?.decided_by;
        const isPutBack = update.$unset !== undefined;
        if (isPutBack && putBackError) throw putBackError;
        const gate =
          typeof stampedBy === 'string' ? stampGates.get(stampedBy) : null;
        await (gate ?? turn());
        // One document, one step: the check and the write cannot be split.
        const row = claims.get(String(filter._id));
        if (!matches(row, filter)) return { matchedCount: 0, modifiedCount: 0 };
        apply(row as Row, update);
        return { matchedCount: 1, modifiedCount: 1 };
      },
    },
    userModel: {
      findById: (id) => ({
        select: () => ({
          lean: () => ({
            exec: async () => {
              await turn();
              const row = members.get(String(id));
              return row ? { ...row } : null;
            },
          }),
        }),
      }),
      updateOne: async (filter, update) => {
        memberWrites.push({ filter, update });
        beforeMemberWrite?.();
        await turn();
        if (memberWriteError) throw memberWriteError;
        const row = members.get(String(filter._id));
        if (!matches(row, filter)) return { modifiedCount: 0 };
        apply(row as Row, update);
        return { modifiedCount: 1 };
      },
    },
    questOutboxModel: {
      updateOne: async (filter, update) => {
        await turn();
        const key = `${String(filter.source_type)}:${String(filter.source_event_id)}`;
        if (!outbox.has(key))
          outbox.set(key, { ...(update.$setOnInsert as Row) });
        return {};
      },
    },
    warn,
  };

  return {
    deps,
    warn,
    /** The claim as stored now. */
    claim: (): Row => ({ ...(claims.get(CLAIM_ID) as Row) }),
    /** The claim's stored row, for a test that edits it behind the settle. */
    claimRow: (): Row => claims.get(CLAIM_ID) as Row,
    member: (id: string): Row | undefined => members.get(id),
    memberRow: (id: string): Row => members.get(id) as Row,
    outboxRows: (): Row[] => [...outbox.values()],
    /** Writes that gave somebody an inviter (the take-back unsets instead). */
    credits: () =>
      memberWrites.filter(
        (write) => (write.update.$set as Row | undefined)?.referred_by,
      ),
    lineUpReads(parties: number) {
      readLineUp = lineUp(parties);
    },
    holdStampOf(adminId: string): () => void {
      let release: () => void = () => undefined;
      stampGates.set(
        adminId,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
    onBeforeMemberWrite(fn: () => void) {
      beforeMemberWrite = fn;
    },
    failMemberWrite(error: Error) {
      memberWriteError = error;
    },
    failPutBack(error: Error) {
      putBackError = error;
    },
  };
}

type World = ReturnType<typeof makeWorld>;

const pendingClaim = (): Row => ({
  _id: new Types.ObjectId(CLAIM_ID),
  claimant_id: new Types.ObjectId(FRIEND),
  inviter_id: new Types.ObjectId(INVITER),
  status: 'pending',
});

const unmatchedClaim = (): Row => ({
  _id: new Types.ObjectId(CLAIM_ID),
  inviter_id: new Types.ObjectId(INVITER),
  masked: 'friend•••',
  status: 'unmatched',
});

const decide = (
  adminId: string,
  approve: boolean,
  extra: Partial<ReferralClaimSettleInput> = {},
): ReferralClaimSettleInput => ({
  adminId,
  approve,
  claimId: CLAIM_ID,
  // Two admins never share a millisecond in the put-back's ownership filter.
  now: new Date(NOW.getTime() + (adminId === BOB ? 1 : 0)),
  ...(approve ? {} : { reason: `Not an invitation, said ${adminId}.` }),
  ...extra,
});

/**
 * Both calls read the claim waiting and pass every check; `loser`'s stamp is
 * parked until `winner` has finished, so `winner` stamps first whatever the
 * two had already done.
 */
async function race(
  world: World,
  winner: ReferralClaimSettleInput,
  loser: ReferralClaimSettleInput,
) {
  world.lineUpReads(2);
  const letLoserStamp = world.holdStampOf(loser.adminId);
  const winning = settleReferralClaim(world.deps, winner);
  const losing = settleReferralClaim(world.deps, loser);
  const won = await winning;
  letLoserStamp();
  const lost = await losing;
  return { lost, won };
}

describe('two decisions on one referral claim at once (#5225)', () => {
  const friendOnly = () => ({ [FRIEND]: { referred_by: '' } });

  describe.each([
    ['an Approve ahead of a Reject', decide(ANN, true), decide(BOB, false)],
    ['a Reject ahead of an Approve', decide(ANN, false), decide(BOB, true)],
    ['an Approve ahead of an Approve', decide(ANN, true), decide(BOB, true)],
    ['a Reject ahead of a Reject', decide(ANN, false), decide(BOB, false)],
  ])('given %s, both having read the claim waiting', (_name, winner, loser) => {
    it('then exactly one settles and the other answers not_pending', async () => {
      const world = makeWorld({ claim: pendingClaim(), members: friendOnly() });

      const { lost, won } = await race(world, winner, loser);

      expect(won).toEqual({
        settled: true,
        status: winner.approve ? 'approved' : 'rejected',
      });
      expect(lost).toEqual({ settled: false, status: 'not_pending' });
    });

    it('then the claim, the friend and the points all follow the winner', async () => {
      const world = makeWorld({ claim: pendingClaim(), members: friendOnly() });

      await race(world, winner, loser);

      expect(world.claim()).toMatchObject({
        decided_by: winner.adminId,
        status: winner.approve ? 'approved' : 'rejected',
      });
      expect(world.member(FRIEND)?.referred_by).toBe(
        winner.approve ? INVITER : '',
      );
      expect(world.outboxRows()).toHaveLength(winner.approve ? 1 : 0);
    });

    it('then the losing decision wrote nothing at all', async () => {
      const world = makeWorld({ claim: pendingClaim(), members: friendOnly() });

      await race(world, winner, loser);

      // One credit when the winner approved, none when it rejected: a loser
      // that approved never reached the member.
      expect(world.credits()).toHaveLength(winner.approve ? 1 : 0);
      expect(world.claim().decided_reason).toBe(
        winner.approve
          ? undefined
          : `Not an invitation, said ${winner.adminId}.`,
      );
    });
  });

  describe.each([
    ['an Approve and a Reject', [decide(ANN, true), decide(BOB, false)]],
    ['a Reject and an Approve', [decide(ANN, false), decide(BOB, true)]],
    ['two Approves', [decide(ANN, true), decide(BOB, true)]],
    ['two Rejects', [decide(ANN, false), decide(BOB, false)]],
  ])('given %s started together with nothing held back', (_name, decisions) => {
    it('then one settles, and the ledger and the claim agree', async () => {
      const world = makeWorld({ claim: pendingClaim(), members: friendOnly() });
      world.lineUpReads(2);

      const results = await Promise.all(
        decisions.map((decision) => settleReferralClaim(world.deps, decision)),
      );

      expect(results.filter((result) => result.settled)).toHaveLength(1);
      expect(results.filter((result) => !result.settled)).toEqual([
        { settled: false, status: 'not_pending' },
      ]);
      const approved = world.claim().status === 'approved';
      expect(world.member(FRIEND)?.referred_by).toBe(approved ? INVITER : '');
      expect(world.outboxRows()).toHaveLength(approved ? 1 : 0);
    });
  });

  /*
   * The worse variant. An `unmatched` report names nobody, so each approval
   * names the account its admin found. The member filter cannot help, because
   * the two writes land on different documents: before the stamp decided it,
   * both accounts gained the inviter and the claim named only one of them.
   */
  it('given two approvals of one unmatched report naming two accounts > then only the winning account is credited', async () => {
    const world = makeWorld({
      claim: unmatchedClaim(),
      members: { [FRIEND]: { referred_by: '' }, [OTHER_FRIEND]: {} },
    });

    const { lost, won } = await race(
      world,
      decide(ANN, true, { friendId: FRIEND }),
      decide(BOB, true, { friendId: OTHER_FRIEND }),
    );

    expect(won).toEqual({ settled: true, status: 'approved' });
    expect(lost).toEqual({ settled: false, status: 'not_pending' });
    expect(world.member(FRIEND)?.referred_by).toBe(INVITER);
    expect(world.member(OTHER_FRIEND)?.referred_by).toBeUndefined();
    expect(String(world.claim().claimant_id)).toBe(FRIEND);
    expect(world.outboxRows()).toHaveLength(1);
  });

  /*
   * One admin pressing twice after the panel reopened is the same race with
   * the same name on both sides.
   */
  it('given the same admin deciding twice at once > then the second is not_pending', async () => {
    const world = makeWorld({ claim: pendingClaim(), members: friendOnly() });
    world.lineUpReads(2);

    const results = await Promise.all([
      settleReferralClaim(world.deps, decide(ANN, true)),
      settleReferralClaim(world.deps, decide(ANN, true)),
    ]);

    expect(results).toEqual([
      { settled: true, status: 'approved' },
      { settled: false, status: 'not_pending' },
    ]);
    expect(world.credits()).toHaveLength(1);
    expect(world.outboxRows()).toHaveLength(1);
  });
});

/*
 * The stamp now comes first, so an approval the member write then refuses has
 * already stamped the claim. It must put the claim back as it found it: the
 * contract is that a refused approval changes nothing and the claim keeps
 * waiting for an operator.
 */
describe('an approval refused after it won the stamp (#5225)', () => {
  it('given the friend gained an inviter after the read > then the claim goes back to waiting and nothing is queued', async () => {
    const world = makeWorld({
      claim: pendingClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.onBeforeMemberWrite(() => {
      world.memberRow(FRIEND).referred_by = SOMEBODY_ELSE;
    });

    await expect(
      settleReferralClaim(world.deps, decide(ANN, true)),
    ).resolves.toEqual({ settled: false, status: 'already_referred' });

    expect(world.claim()).toEqual(pendingClaim());
    expect(world.member(FRIEND)?.referred_by).toBe(SOMEBODY_ELSE);
    expect(world.outboxRows()).toHaveLength(0);
  });

  it('given an unmatched report approved for an account that was just credited > then it goes back with no account on it', async () => {
    const world = makeWorld({
      claim: unmatchedClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.onBeforeMemberWrite(() => {
      world.memberRow(FRIEND).referred_by = SOMEBODY_ELSE;
    });

    await expect(
      settleReferralClaim(world.deps, decide(ANN, true, { friendId: FRIEND })),
    ).resolves.toEqual({ settled: false, status: 'already_referred' });

    expect(world.claim()).toEqual(unmatchedClaim());
  });

  it('given the claim was put back > then an operator can still settle it', async () => {
    const world = makeWorld({
      claim: pendingClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.onBeforeMemberWrite(() => {
      world.memberRow(FRIEND).referred_by = SOMEBODY_ELSE;
    });
    await settleReferralClaim(world.deps, decide(ANN, true));

    await expect(
      settleReferralClaim(world.deps, decide(BOB, false)),
    ).resolves.toEqual({ settled: true, status: 'rejected' });
    expect(world.claim()).toMatchObject({
      decided_by: BOB,
      status: 'rejected',
    });
  });

  it('given the member write throws > then the claim goes back to waiting and the error surfaces', async () => {
    const world = makeWorld({
      claim: pendingClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.failMemberWrite(new Error('mongo down'));

    await expect(
      settleReferralClaim(world.deps, decide(ANN, true)),
    ).rejects.toThrow('mongo down');

    expect(world.claim()).toEqual(pendingClaim());
    expect(world.outboxRows()).toHaveLength(0);
  });

  /*
   * The put-back is the one write that can leave a claim stamped with nobody
   * credited, so a failure there is never answered as "nothing was changed".
   */
  it('given the put-back fails too > then the error surfaces and a warning names the claim', async () => {
    const world = makeWorld({
      claim: pendingClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.onBeforeMemberWrite(() => {
      world.memberRow(FRIEND).referred_by = SOMEBODY_ELSE;
    });
    world.failPutBack(new Error('mongo gone'));

    await expect(
      settleReferralClaim(world.deps, decide(ANN, true)),
    ).rejects.toThrow('mongo gone');

    expect(world.warn).toHaveBeenCalledWith(expect.stringContaining(CLAIM_ID));
    expect(world.claim()).toMatchObject({ status: 'approved' });
  });

  /*
   * The put-back matches only the stamp it made: this admin, this instant.
   * The other decision here is an approval too, so the status alone would not
   * tell the two apart; only the ownership clauses keep it from being undone.
   * Nothing in the settle can produce this state (a claim stamped by one call
   * cannot be stamped by another), so it takes a hand edit or a later change
   * to prove the put-back never reaches past its own stamp.
   */
  it('given somebody else holds an approval on the claim > then the put-back leaves it alone', async () => {
    const world = makeWorld({
      claim: pendingClaim(),
      members: { [FRIEND]: { referred_by: '' } },
    });
    world.onBeforeMemberWrite(() => {
      world.memberRow(FRIEND).referred_by = SOMEBODY_ELSE;
      Object.assign(world.claimRow(), {
        decided_at: new Date(NOW.getTime() + 60_000),
        decided_by: BOB,
        status: 'approved',
      });
    });

    await settleReferralClaim(world.deps, decide(ANN, true));

    expect(world.claim()).toMatchObject({
      decided_at: new Date(NOW.getTime() + 60_000),
      decided_by: BOB,
      status: 'approved',
    });
  });
});
