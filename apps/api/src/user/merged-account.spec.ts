import { Types } from 'mongoose';

import {
  MERGE_CHAIN_MAX_HOPS,
  MergedAccountUnresolvedError,
  closedAccountsOf,
  followMergedAccount,
  mergeFamilyIds,
  readMergedPointer,
  resolveMergedUserId,
  type MergeLinkRow,
} from './merged-account';

/** An in-memory `users` table keyed by hex id, read the way the loaders read it. */
function table(rows: MergeLinkRow[]) {
  const byId = new Map(rows.map((row) => [String(row._id), row]));
  const reads: string[] = [];
  const load = jest.fn(async (id: Types.ObjectId) => {
    reads.push(id.toHexString());
    return byId.get(id.toHexString()) ?? null;
  });
  return { load, reads };
}

const oid = () => new Types.ObjectId();

describe('readMergedPointer (#4336 slice C)', () => {
  it('given no pointer (absent or null) > then not merged', () => {
    expect(readMergedPointer(undefined)).toEqual({ state: 'none' });
    expect(readMergedPointer(null)).toEqual({ state: 'none' });
  });

  it('given an ObjectId > then merged into that id', () => {
    const kept = oid();
    const pointer = readMergedPointer(kept);
    expect(pointer.state).toBe('merged');
    expect(pointer.state === 'merged' && pointer.into.toHexString()).toBe(
      kept.toHexString(),
    );
  });

  it('given the 24-hex string form (#2867) in either case > then merged into that id', () => {
    const kept = oid();
    for (const stored of [
      kept.toHexString(),
      kept.toHexString().toUpperCase(),
    ]) {
      const pointer = readMergedPointer(stored);
      expect(pointer.state === 'merged' && pointer.into.toHexString()).toBe(
        kept.toHexString(),
      );
    }
  });

  it.each([
    ['a blank string', ''],
    ['a name', 'Somchai'],
    ['a short hex', 'abc123'],
    ['a padded id', ` ${'a'.repeat(24)} `],
    ['a number', 42],
    ['false', false],
    ['an empty object', {}],
    ['an array of ids', [new Types.ObjectId()]],
  ])('given %s > then malformed, never "not merged" (#5165 L4)', (_, value) => {
    expect(readMergedPointer(value)).toEqual({ state: 'malformed' });
  });
});

describe('followMergedAccount (#4336 slice C)', () => {
  it('given an account with no pointer > then it is its own account, with no read', async () => {
    const start = { _id: oid() };
    const { load } = table([start]);

    await expect(followMergedAccount(start, load)).resolves.toEqual({
      account: start,
      hops: 0,
    });
    expect(load).not.toHaveBeenCalled();
  });

  it('given A merged into B > then B, one hop', async () => {
    const b = { _id: oid() };
    const a = { _id: oid(), merged_into_user_id: b._id };
    const { load } = table([a, b]);

    await expect(followMergedAccount(a, load)).resolves.toEqual({
      account: b,
      hops: 1,
    });
  });

  it('given A into B, then B into C > then C, two hops (AC 16 chain)', async () => {
    const c = { _id: oid() };
    const b = { _id: oid(), merged_into_user_id: c._id };
    const a = { _id: oid(), merged_into_user_id: b._id };
    const { load, reads } = table([a, b, c]);

    const result = await followMergedAccount(a, load);

    expect(String(result.account._id)).toBe(c._id.toHexString());
    expect(result.hops).toBe(2);
    expect(reads).toEqual([b._id.toHexString(), c._id.toHexString()]);
  });

  it('given a pointer stored as a hex string mid-chain > then it is followed', async () => {
    const c = { _id: oid() };
    const b = { _id: oid(), merged_into_user_id: c._id.toHexString() };
    const a = { _id: oid(), merged_into_user_id: b._id };
    const { load } = table([a, b, c]);

    const result = await followMergedAccount(a, load);
    expect(String(result.account._id)).toBe(c._id.toHexString());
  });

  it('given a malformed pointer on the start > then it fails closed (malformed)', async () => {
    const a = { _id: oid(), merged_into_user_id: 'Somchai' };
    const { load } = table([a]);

    await expect(followMergedAccount(a, load)).rejects.toMatchObject({
      name: 'MergedAccountUnresolvedError',
      reason: 'malformed',
    });
    expect(load).not.toHaveBeenCalled();
  });

  it('given a malformed pointer further up the chain > then it fails closed (malformed)', async () => {
    const b = { _id: oid(), merged_into_user_id: { $oid: 'x' } };
    const a = { _id: oid(), merged_into_user_id: b._id };
    const { load } = table([a, b]);

    await expect(followMergedAccount(a, load)).rejects.toMatchObject({
      reason: 'malformed',
    });
  });

  it('given a pointer to an account that does not exist > then it fails closed (missing)', async () => {
    const a = { _id: oid(), merged_into_user_id: oid() };
    const { load } = table([a]);

    await expect(followMergedAccount(a, load)).rejects.toMatchObject({
      reason: 'missing',
    });
  });

  it('given an account merged into itself > then it fails closed (cycle), with no read', async () => {
    const id = oid();
    const a = { _id: id, merged_into_user_id: id.toHexString() };
    const { load } = table([a]);

    await expect(followMergedAccount(a, load)).rejects.toMatchObject({
      reason: 'cycle',
    });
    expect(load).not.toHaveBeenCalled();
  });

  it('given A into B and B into A > then it fails closed (cycle)', async () => {
    const aId = oid();
    const bId = oid();
    const a = { _id: aId, merged_into_user_id: bId };
    const b = { _id: bId, merged_into_user_id: aId };
    const { load } = table([a, b]);

    await expect(followMergedAccount(a, load)).rejects.toMatchObject({
      reason: 'cycle',
    });
  });

  it('given a chain one hop longer than the cap > then it fails closed (too_deep)', async () => {
    const ids = Array.from({ length: MERGE_CHAIN_MAX_HOPS + 2 }, oid);
    const rows: MergeLinkRow[] = ids.map((id, index) => ({
      _id: id,
      ...(index + 1 < ids.length
        ? { merged_into_user_id: ids[index + 1] }
        : {}),
    }));
    const { load } = table(rows);

    await expect(followMergedAccount(rows[0], load)).rejects.toMatchObject({
      reason: 'too_deep',
    });
    expect(load).toHaveBeenCalledTimes(MERGE_CHAIN_MAX_HOPS);
  });

  it('given a chain exactly at the cap > then it lands on the last account', async () => {
    const ids = Array.from({ length: MERGE_CHAIN_MAX_HOPS + 1 }, oid);
    const rows: MergeLinkRow[] = ids.map((id, index) => ({
      _id: id,
      ...(index + 1 < ids.length
        ? { merged_into_user_id: ids[index + 1] }
        : {}),
    }));
    const { load } = table(rows);

    const result = await followMergedAccount(rows[0], load);
    expect(String(result.account._id)).toBe(ids[ids.length - 1].toHexString());
    expect(result.hops).toBe(MERGE_CHAIN_MAX_HOPS);
  });

  it('given a failure > then the error names the reason and the account it stopped at, not a person', async () => {
    const a = { _id: oid(), merged_into_user_id: 'not-an-id' };
    const { load } = table([a]);

    const error = await followMergedAccount(a, load).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MergedAccountUnresolvedError);
    expect((error as MergedAccountUnresolvedError).at).toBe(
      a._id.toHexString(),
    );
    expect((error as Error).message).not.toContain('not-an-id');
  });
});

describe('resolveMergedUserId (#4336 slice C)', () => {
  it('given an id with no user row > then the id unchanged (nothing to follow)', async () => {
    const id = oid();
    const { load } = table([]);

    const resolved = await resolveMergedUserId(id, load);
    expect(resolved.toHexString()).toBe(id.toHexString());
  });

  it('given the hex string of a closed account > then the kept id', async () => {
    const kept = { _id: oid() };
    const closed = { _id: oid(), merged_into_user_id: kept._id };
    const { load } = table([closed, kept]);

    const resolved = await resolveMergedUserId(closed._id.toHexString(), load);
    expect(resolved.toHexString()).toBe(kept._id.toHexString());
  });

  it('given an account that was never merged > then its own id', async () => {
    const live = { _id: oid() };
    const { load } = table([live]);

    const resolved = await resolveMergedUserId(live._id, load);
    expect(resolved.toHexString()).toBe(live._id.toHexString());
  });

  it('given an account that was never merged > then exactly the id asked for, never the id a read returned', async () => {
    const asked = oid();
    // A read that answers with some other row (a stale cache, a bad double)
    // must not change whose id this is when nothing was merged.
    const load = jest.fn(async () => ({ _id: oid() }));

    const resolved = await resolveMergedUserId(asked, load);
    expect(resolved.toHexString()).toBe(asked.toHexString());
  });

  it('given a chain that ends on a row whose id is not an id > then it fails closed', async () => {
    const closed = { _id: oid(), merged_into_user_id: oid() };
    const load = jest.fn(async (id: Types.ObjectId) =>
      id.equals(closed._id) ? closed : { _id: 'not-an-id' },
    );

    await expect(resolveMergedUserId(closed._id, load)).rejects.toMatchObject({
      reason: 'malformed',
    });
  });

  it('given a value that is not an id > then it throws instead of guessing', async () => {
    const { load } = table([]);
    await expect(resolveMergedUserId('guest', load)).rejects.toMatchObject({
      reason: 'malformed',
    });
    expect(load).not.toHaveBeenCalled();
  });

  it('given a broken chain > then it fails closed', async () => {
    const closed = { _id: oid(), merged_into_user_id: 42 };
    const { load } = table([closed]);

    await expect(resolveMergedUserId(closed._id, load)).rejects.toMatchObject({
      reason: 'malformed',
    });
  });
});

/**
 * #4336 review round 2 (MR2-1): a kept account's closed accounts are found
 * by `_id` from its own `merged_account_ids` list (slice B2 writes it), never
 * by a search for who points at it.
 */
describe('closedAccountsOf (#4336 review round 2)', () => {
  type Row = Record<string, unknown> & { _id: Types.ObjectId };

  function reader(rows: Row[]) {
    return jest.fn(async (ids: Types.ObjectId[]) =>
      rows.filter((row) => ids.some((id) => id.equals(row._id))),
    );
  }

  it('given a kept account with no list (before B2) > then none, and nothing is read', async () => {
    const read = reader([]);

    await expect(closedAccountsOf({ _id: oid() }, read)).resolves.toEqual([]);
    await expect(
      closedAccountsOf({ _id: oid(), merged_account_ids: [] }, read),
    ).resolves.toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('given A into B, then B into K (one pointer stored as a string) > then B and A, read by id one level at a time', async () => {
    const k = oid();
    const b: Row = { _id: oid(), merged_into_user_id: k.toHexString() };
    const a: Row = { _id: oid(), merged_into_user_id: b._id };
    b.merged_account_ids = [a._id];
    const read = reader([a, b]);

    const found = await closedAccountsOf(
      { _id: k, merged_account_ids: [b._id] },
      read,
    );

    expect(found.map((row) => String(row._id))).toEqual([
      b._id.toHexString(),
      a._id.toHexString(),
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0][0].map(String)).toEqual([b._id.toHexString()]);
  });

  it('given a listed account that does not point at the account listing it > then it is left out and reported', async () => {
    const k = oid();
    const stranger: Row = { _id: oid(), merged_into_user_id: oid() };
    const unmerged: Row = { _id: oid() };
    const broken: Row = { _id: oid(), merged_into_user_id: 'Somchai' };
    const mismatch = jest.fn();

    const found = await closedAccountsOf(
      {
        _id: k,
        merged_account_ids: [stranger._id, unmerged._id, broken._id],
      },
      reader([stranger, unmerged, broken]),
      mismatch,
    );

    expect(found).toEqual([]);
    expect(mismatch).toHaveBeenCalledTimes(3);
  });

  it('given an erased closed account with an account merged into it > then the erased one is skipped and the one below it is still found', async () => {
    const k = oid();
    const b: Row = {
      _id: oid(),
      merged_into_user_id: k,
      anonymized_at: new Date('2026-10-01T00:00:00Z'),
    };
    const a: Row = { _id: oid(), merged_into_user_id: b._id };
    b.merged_account_ids = [a._id];

    const found = await closedAccountsOf(
      { _id: k, merged_account_ids: [b._id] },
      reader([a, b]),
    );

    expect(found.map((row) => String(row._id))).toEqual([a._id.toHexString()]);
  });

  it('given a loop in the lists > then each account is read once and the walk ends', async () => {
    const k = oid();
    const b: Row = { _id: oid(), merged_into_user_id: k };
    b.merged_account_ids = [k, b._id];
    const read = reader([b]);

    const found = await closedAccountsOf(
      { _id: k, merged_account_ids: [b._id] },
      read,
    );

    expect(found.map((row) => String(row._id))).toEqual([b._id.toHexString()]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('mergeFamilyIds (#4336 slice B2 review M2)', () => {
  type Row = Record<string, unknown> & { _id: Types.ObjectId };
  const reader = (rows: Row[]) =>
    jest.fn(async (ids: Types.ObjectId[]) =>
      rows.filter((row) => ids.some((id) => id.equals(row._id))),
    );

  it('an account that lists nothing is its own family, with no read', async () => {
    const read = reader([]);
    const k = new Types.ObjectId();

    await expect(mergeFamilyIds({ _id: k }, read)).resolves.toEqual([k]);
    await expect(
      mergeFamilyIds({ _id: k, merged_account_ids: [] }, read),
    ).resolves.toEqual([k]);
    expect(read).not.toHaveBeenCalled();
  });

  it('the account first, then every account merged into it along a chain, an erased one included', async () => {
    const k = new Types.ObjectId();
    const c: Row = {
      _id: new Types.ObjectId(),
      merged_into_user_id: k,
      anonymized_at: new Date('2026-11-01T00:00:00.000Z'),
    };
    const a: Row = { _id: new Types.ObjectId(), merged_into_user_id: c._id };
    c.merged_account_ids = [a._id];

    const family = await mergeFamilyIds(
      { _id: k, merged_account_ids: [c._id] },
      reader([a, c]),
    );

    expect(family.map(String)).toEqual([
      String(k),
      String(c._id),
      String(a._id),
    ]);
  });
});
