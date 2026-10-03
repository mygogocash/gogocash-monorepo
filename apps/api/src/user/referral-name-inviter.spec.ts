import {
  REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT,
  REFERRAL_NAME_INVITER_WINDOW_DAYS,
  decideNameInviter,
  inviterChainReaches,
} from './referral-name-inviter';

const FRIEND = '6a78a0fa0b79a708a0801115';
const INVITER = '6a78a0fa0b79a708a0801999';
const NOW = new Date('2026-09-17T04:00:00.000Z');
const JOINED = new Date('2026-09-10T04:00:00.000Z');

function base(over: Record<string, unknown> = {}) {
  return {
    accountCreatedAt: JOINED,
    friendId: FRIEND,
    now: NOW,
    referredBy: '',
    resolvedInviterId: INVITER,
    ...over,
  };
}

describe('the friend naming their own inviter', () => {
  /*
   * Matches the founder's link attribution window of 2026-08-11 rather than
   * inventing a second number. Two windows for the same question would credit
   * the same friend differently depending on which door they came through.
   */
  it('given the window > then it is the same thirty days links already get', () => {
    expect(REFERRAL_NAME_INVITER_WINDOW_DAYS).toBe(30);
  });

  it('given a friend with no inviter inside the window > then it is allowed', () => {
    expect(decideNameInviter(base())).toEqual({ ok: true });
  });

  /*
   * The strongest evidence we can get: the one person with nothing to gain is
   * the one saying it. It still never overwrites an existing inviter — that
   * would move a bonus from one member to another with no record of why.
   */
  it('given the friend already has an inviter > then it refuses rather than replaces', () => {
    expect(decideNameInviter(base({ referredBy: INVITER }))).toEqual({
      ok: false,
      reason: 'already_referred',
    });
  });

  it('given a code nobody owns > then it is not found', () => {
    expect(decideNameInviter(base({ resolvedInviterId: null }))).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('given the friend naming themselves > then it refuses', () => {
    expect(decideNameInviter(base({ resolvedInviterId: FRIEND }))).toEqual({
      ok: false,
      reason: 'self_referral',
    });
  });

  it('given an account older than the window > then the door has closed', () => {
    expect(
      decideNameInviter(
        base({ accountCreatedAt: new Date('2026-07-01T00:00:00.000Z') }),
      ),
    ).toEqual({ ok: false, reason: 'window_closed' });
  });

  it('given the last moment of the window > then it is still open', () => {
    const joined = new Date(NOW.getTime() - 30 * 86_400_000 + 1_000);
    expect(decideNameInviter(base({ accountCreatedAt: joined }))).toEqual({
      ok: true,
    });
  });

  /*
   * An account with no readable creation date must not get an unlimited door
   * by accident. Refusing is the safe direction: nobody is harmed by being
   * told to use the inviter's report instead.
   */
  it('given no readable join date > then the window is treated as closed', () => {
    expect(decideNameInviter(base({ accountCreatedAt: undefined }))).toEqual({
      ok: false,
      reason: 'window_closed',
    });
  });

  /*
   * Check order is message priority. "We do not know that code" is the one the
   * friend can act on, so it is answered before anything about their account.
   */
  it('given several problems at once > then the code is answered first', () => {
    expect(
      decideNameInviter(base({ referredBy: INVITER, resolvedInviterId: null })),
    ).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('the friend naming somebody they themselves invited', () => {
  /*
   * A loop is checked last. It is the only refusal that needs reads beyond the
   * friend's own row, so it is asked only once every cheaper answer has said
   * yes, and a friend with an unknown code or a closed window hears that first.
   */
  it('given the inviter chain reaches the friend > then it refuses as a loop', () => {
    expect(
      decideNameInviter(base({ inviterChainReachesFriend: true })),
    ).toEqual({ ok: false, reason: 'referral_cycle' });
  });

  it('given the inviter chain does not reach the friend > then it is allowed', () => {
    expect(
      decideNameInviter(base({ inviterChainReachesFriend: false })),
    ).toEqual({ ok: true });
  });

  it('given a loop and any other problem > then the other problem is answered first', () => {
    const loop = { inviterChainReachesFriend: true };
    expect(
      decideNameInviter(base({ ...loop, resolvedInviterId: null })),
    ).toEqual({ ok: false, reason: 'not_found' });
    expect(
      decideNameInviter(base({ ...loop, resolvedInviterId: FRIEND })),
    ).toEqual({ ok: false, reason: 'self_referral' });
    expect(decideNameInviter(base({ ...loop, referredBy: INVITER }))).toEqual({
      ok: false,
      reason: 'already_referred',
    });
    expect(
      decideNameInviter(
        base({ ...loop, accountCreatedAt: new Date('2026-07-01T00:00:00Z') }),
      ),
    ).toEqual({ ok: false, reason: 'window_closed' });
  });
});

describe('walking an inviter chain', () => {
  const A = '6a78a0fa0b79a708a0800001';
  const B = '6a78a0fa0b79a708a0800002';
  const C = '6a78a0fa0b79a708a0800003';
  const D = '6a78a0fa0b79a708a0800004';

  /** `referred_by` per member; a missing key is a member with no inviter. */
  function reader(chain: Record<string, unknown>) {
    return jest.fn((id: string) => Promise.resolve(chain[id]));
  }

  it('given the same limit as the admin repair guard > then it is 25 hops', () => {
    expect(REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT).toBe(25);
  });

  it('given A names B while B was referred by A > then it is a loop', async () => {
    await expect(inviterChainReaches(reader({ [B]: A }), B, A)).resolves.toBe(
      true,
    );
  });

  it('given A names B while B came from C and C from A > then it is a loop', async () => {
    await expect(
      inviterChainReaches(reader({ [B]: C, [C]: A }), B, A),
    ).resolves.toBe(true);
  });

  it('given an ordinary chain above the inviter > then it is not a loop', async () => {
    const read = reader({ [B]: C, [C]: D });
    await expect(inviterChainReaches(read, B, A)).resolves.toBe(false);
    expect(read.mock.calls.map(([id]) => id)).toEqual([B, C, D]);
  });

  it('given ids that differ only in case or padding > then they still match', async () => {
    await expect(
      inviterChainReaches(reader({ [B]: ` ${A.toUpperCase()} ` }), B, A),
    ).resolves.toBe(true);
  });

  /*
   * FAIL CLOSED (#2608): running out of reads has not shown the chain is
   * loop-free, so it refuses rather than credits on a guess.
   */
  it('given a chain longer than the limit > then it stops and refuses', async () => {
    const ids = Array.from(
      { length: 40 },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    const chain: Record<string, unknown> = {};
    ids.forEach((id, i) => {
      if (i + 1 < ids.length) chain[id] = ids[i + 1];
    });
    // The friend sits at the very top, past the limit.
    chain[ids[ids.length - 1]] = A;
    const read = reader(chain);

    await expect(inviterChainReaches(read, ids[0], A)).resolves.toBe(true);
    expect(read).toHaveBeenCalledTimes(REFERRAL_NAME_INVITER_CHAIN_WALK_LIMIT);
  });

  it('given a loop above the inviter that excludes the friend > then it ends', async () => {
    const read = reader({ [B]: C, [C]: D, [D]: C });
    await expect(inviterChainReaches(read, B, A)).resolves.toBe(false);
    expect(read.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('given a missing or invalid id in the chain > then the walk just ends', async () => {
    await expect(
      inviterChainReaches(reader({ [B]: 'not-an-id' }), B, A),
    ).resolves.toBe(false);
    await expect(
      inviterChainReaches(reader({ [B]: { $ne: null } }), B, A),
    ).resolves.toBe(false);
    await expect(inviterChainReaches(reader({}), B, A)).resolves.toBe(false);
    const read = reader({ [B]: A });
    await expect(inviterChainReaches(read, 'nope', A)).resolves.toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('given the reader fails > then the error surfaces rather than allowing', async () => {
    const read = jest.fn(() => Promise.reject(new Error('db down')));
    await expect(inviterChainReaches(read, B, A)).rejects.toThrow('db down');
  });
});
