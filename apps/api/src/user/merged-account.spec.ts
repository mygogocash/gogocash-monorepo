import { Types } from 'mongoose';

import {
  MERGE_CHAIN_MAX_HOPS,
  MergedAccountUnresolvedError,
  followMergedAccount,
  mergedIntoAnyFilter,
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

describe('mergedIntoAnyFilter (#4336 slice C)', () => {
  it('given ids > then it matches the ObjectId form and, past Mongoose casting, the hex string form', () => {
    const a = oid();
    const b = oid();

    expect(mergedIntoAnyFilter([a, b])).toEqual({
      $or: [
        { merged_into_user_id: { $in: [a, b] } },
        {
          $expr: {
            $in: ['$merged_into_user_id', [a.toHexString(), b.toHexString()]],
          },
        },
      ],
    });
  });
});
