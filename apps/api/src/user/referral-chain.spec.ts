import { Types } from 'mongoose';

import {
  REFERRAL_CHAIN_WALK_LIMIT,
  inviterChainReaches,
  inviterRows,
  keptInviterId,
  referredByReader,
  walkInviterChain,
} from './referral-chain';

/**
 * #2608 — the one inviter-chain walk behind every door that writes
 * `referred_by`: the inviter's report, the friend's "Who invited you?", the
 * operator's claim queue, the nightly matcher and the admin repair.
 *
 * The rule each door asks it: would recording `inviter` as `friend`'s inviter
 * close a loop? It does when `friend` already sits somewhere above `inviter`.
 */
describe('walking an inviter chain (shared)', () => {
  const A = '6a78a0fa0b79a708a0800001';
  const B = '6a78a0fa0b79a708a0800002';
  const C = '6a78a0fa0b79a708a0800003';
  const D = '6a78a0fa0b79a708a0800004';

  /** `referred_by` per member; a missing key is a member with no inviter. */
  function reader(chain: Record<string, unknown>) {
    return jest.fn((id: string) => Promise.resolve(chain[id]));
  }

  /** 40 distinct members, each invited by the next. */
  function longChain(top: unknown) {
    const ids = Array.from(
      { length: 40 },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    const chain: Record<string, unknown> = {};
    ids.forEach((id, i) => {
      if (i + 1 < ids.length) chain[id] = ids[i + 1];
    });
    if (top !== undefined) chain[ids[ids.length - 1]] = top;
    return { chain, start: ids[0] };
  }

  it('given the limit > then it is 25 reads, as both guards always used', () => {
    expect(REFERRAL_CHAIN_WALK_LIMIT).toBe(25);
  });

  it("given B was invited by A > then recording B as A's inviter reaches A", async () => {
    await expect(walkInviterChain(reader({ [B]: A }), B, A)).resolves.toBe(
      'reaches',
    );
  });

  it('given a three-member loop through C > then it reaches', async () => {
    await expect(
      walkInviterChain(reader({ [B]: C, [C]: A }), B, A),
    ).resolves.toBe('reaches');
  });

  it('given an ordinary chain that tops out > then it is clear', async () => {
    const read = reader({ [B]: C, [C]: D });
    await expect(walkInviterChain(read, B, A)).resolves.toBe('clear');
    expect(read.mock.calls.map(([id]) => id)).toEqual([B, C, D]);
  });

  /*
   * FAIL CLOSED (#2608). A walk that runs out of reads has not shown the chain
   * is loop-free; it has only stopped looking. Reading that as "no loop" let
   * a long enough chain through every guard, so it is its own verdict, and the
   * boolean form refuses on it.
   */
  it('given a chain longer than the limit > then it is too deep, not clear', async () => {
    const { chain, start } = longChain(undefined);
    const read = reader(chain);

    await expect(walkInviterChain(read, start, A)).resolves.toBe('too_deep');
    expect(read).toHaveBeenCalledTimes(REFERRAL_CHAIN_WALK_LIMIT);
  });

  it('given a chain longer than the limit > then the boolean form refuses', async () => {
    const { chain, start } = longChain(A);
    await expect(inviterChainReaches(reader(chain), start, A)).resolves.toBe(
      true,
    );
  });

  it('given a chain that tops out on the last allowed read > then it is clear', async () => {
    // 24 members above the start: the 24th read finds the top.
    const ids = Array.from(
      { length: REFERRAL_CHAIN_WALK_LIMIT },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    const chain: Record<string, unknown> = {};
    ids.forEach((id, i) => {
      if (i + 1 < ids.length) chain[id] = ids[i + 1];
    });
    await expect(walkInviterChain(reader(chain), ids[0], A)).resolves.toBe(
      'clear',
    );
  });

  it('given a loop above the inviter that excludes the friend > then it is clear', async () => {
    // The friend points INTO an existing loop; that adds no loop through them.
    const read = reader({ [B]: C, [C]: D, [D]: C });
    await expect(walkInviterChain(read, B, A)).resolves.toBe('clear');
    expect(read.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('given ids differing only in case or padding > then they still match', async () => {
    await expect(
      inviterChainReaches(reader({ [B]: ` ${A.toUpperCase()} ` }), B, A),
    ).resolves.toBe(true);
  });

  it('given the reader fails > then the error surfaces rather than allowing', async () => {
    const read = jest.fn(() => Promise.reject(new Error('db down')));
    await expect(walkInviterChain(read, B, A)).rejects.toThrow('db down');
    await expect(inviterChainReaches(read, B, A)).rejects.toThrow('db down');
  });

  describe('referredByReader', () => {
    it('given a member > then it asks only for the id and inviter', async () => {
      const select = jest.fn();
      const query = {
        exec: jest.fn(() => Promise.resolve({ _id: B, referred_by: A })),
        lean: jest.fn(),
        select,
      };
      query.lean.mockReturnValue(query);
      select.mockReturnValue(query);
      const findById = jest.fn(() => query);

      await expect(referredByReader({ findById })(B)).resolves.toBe(A);
      expect(String((findById.mock.calls[0] as unknown[])[0])).toBe(B);
      expect((findById.mock.calls[0] as unknown[])[0]).toBeInstanceOf(
        Types.ObjectId,
      );
      expect(select).toHaveBeenCalledWith(
        '_id referred_by merged_into_user_id',
      );
    });

    it('given a value that is not an id > then nothing is read', async () => {
      const findById = jest.fn();
      await expect(referredByReader({ findById })('nope')).resolves.toBeNull();
      expect(findById).not.toHaveBeenCalled();
    });

    /**
     * #4336 review round 1 money L3: an inviter merged into another account
     * is that account, so a loop through a merge is still a loop.
     */
    describe('and a merged account (#4336 review round 1 money L3)', () => {
      const K = 'aaaaaaaaaaaaaaaaaaaaaaaa';
      const C = 'cccccccccccccccccccccccc';
      const I = 'dddddddddddddddddddddddd';

      /** `users`, answered by id like the real reader asks. */
      function table(rows: Record<string, Record<string, unknown>>) {
        const findById = jest.fn((id: unknown) => {
          const row = rows[String(id)] ?? null;
          const query = {
            select: () => query,
            lean: () => query,
            exec: () => Promise.resolve(row),
          };
          return query;
        });
        return { findById };
      }

      it('given K names I as its inviter, and I was invited by C, which was merged into K > then recording it closes a loop', async () => {
        const model = table({
          [I]: { _id: I, referred_by: C },
          [C]: { _id: C, merged_into_user_id: K },
          [K]: { _id: K },
        });

        await expect(
          inviterChainReaches(referredByReader(model), I, K),
        ).resolves.toBe(true);
      });

      it('control: C was never merged > then clear', async () => {
        const model = table({
          [I]: { _id: I, referred_by: C },
          [C]: { _id: C },
          [K]: { _id: K },
        });

        await expect(
          inviterChainReaches(referredByReader(model), I, K),
        ).resolves.toBe(false);
      });

      it('given a broken merge link on the way > then the walk throws (fail closed, never "no loop")', async () => {
        const model = table({
          [I]: { _id: I, referred_by: C },
          [C]: { _id: C, merged_into_user_id: 'Somchai' },
        });

        await expect(
          inviterChainReaches(referredByReader(model), I, K),
        ).rejects.toMatchObject({ name: 'MergedAccountUnresolvedError' });
      });
    });
  });
});

/**
 * #9096: an inviter that was merged into another account is that account. A
 * claim's inviter, or a referral code's owner, is forwarded to the kept
 * account before the loop guard walks from it and before anything is
 * written, so a closed account is never recorded as an inviter.
 */
describe('the account an inviter id names once merges are followed (#9096)', () => {
  const KEPT = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const MIDDLE = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  const CLOSED = 'cccccccccccccccccccccccc';

  /** `users`, answered by id like the real reader asks. */
  function table(rows: Record<string, Record<string, unknown>>) {
    const select = jest.fn();
    const findById = jest.fn((id: unknown) => {
      const row = rows[String(id)] ?? null;
      const query = {
        select: (fields: string) => {
          select(fields);
          return query;
        },
        lean: () => query,
        exec: () => Promise.resolve(row),
      };
      return query;
    });
    return { findById, select };
  }

  it('given an inviter never merged > then the id comes back exactly as given', async () => {
    const model = table({ [CLOSED]: { _id: CLOSED } });

    await expect(
      keptInviterId(inviterRows(model), CLOSED.toUpperCase()),
    ).resolves.toBe(CLOSED.toUpperCase());
  });

  it('given an inviter merged into another account > then the kept account, read through the walk projection', async () => {
    const model = table({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: KEPT },
      [KEPT]: { _id: KEPT },
    });

    await expect(keptInviterId(inviterRows(model), CLOSED)).resolves.toBe(KEPT);
    expect(model.select).toHaveBeenCalledWith(
      '_id referred_by merged_into_user_id',
    );
  });

  it('given two merges in a row > then the last account of the chain', async () => {
    const model = table({
      [CLOSED]: { _id: CLOSED, merged_into_user_id: MIDDLE },
      [MIDDLE]: { _id: MIDDLE, merged_into_user_id: new Types.ObjectId(KEPT) },
      [KEPT]: { _id: KEPT },
    });

    await expect(keptInviterId(inviterRows(model), CLOSED)).resolves.toBe(KEPT);
  });

  it("given no account behind the id > then the id comes back unchanged, for the caller's own rule", async () => {
    await expect(keptInviterId(inviterRows(table({})), CLOSED)).resolves.toBe(
      CLOSED,
    );
  });

  it('given a value that is not an id > then it comes back unchanged and nothing is read', async () => {
    const model = table({});

    await expect(keptInviterId(inviterRows(model), 'nope')).resolves.toBe(
      'nope',
    );
    expect(model.findById).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a pointer that is not an id',
      { [CLOSED]: { _id: CLOSED, merged_into_user_id: 'Somchai' } },
    ],
    [
      'a pointer to no account',
      { [CLOSED]: { _id: CLOSED, merged_into_user_id: KEPT } },
    ],
    [
      'two accounts merged into each other',
      {
        [CLOSED]: { _id: CLOSED, merged_into_user_id: KEPT },
        [KEPT]: { _id: KEPT, merged_into_user_id: CLOSED },
      },
    ],
  ])(
    'given %s > then it throws (fail closed, never the closed account)',
    async (_label, rows) => {
      await expect(
        keptInviterId(inviterRows(table(rows)), CLOSED),
      ).rejects.toMatchObject({
        name: 'MergedAccountUnresolvedError',
      });
    },
  );
});
