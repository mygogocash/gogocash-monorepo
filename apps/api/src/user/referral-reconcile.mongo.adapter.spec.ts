import { Types } from 'mongoose';

import { NO_INVITER_YET } from './referral-claim-settle';
import { MongoReferralReconcileAdapter } from './referral-reconcile.mongo.adapter';

/**
 * The nightly repair's two member calls for the loop guard on MongoDB
 * (#2608, #4336 L3). No store runs the port contract on MongoDB, so the calls
 * are pinned here: one hop reads `_id`, `referred_by` and the merge pointer,
 * raw (dropping the pointer made a loop through a merged account read as
 * clear), and the take-back clears `referred_by` only while it still names
 * the inviter the repair wrote.
 */
const FRIEND = new Types.ObjectId('646703000000000000000003');
const INVITER = '646703000000000000000001';

function adapterWith(userModel: Record<string, unknown>) {
  return new MongoReferralReconcileAdapter(undefined, userModel as never);
}

describe('MongoReferralReconcileAdapter loop guard calls', () => {
  it('reads one hop with the merge pointer, raw', async () => {
    const calls: unknown[] = [];
    const row = {
      _id: FRIEND,
      referred_by: INVITER,
      merged_into_user_id: 'closed by support',
    };
    const adapter = adapterWith({
      findById: (id: unknown) => {
        calls.push(['findById', id]);
        return {
          select: (fields: string) => {
            calls.push(['select', fields]);
            return {
              lean: () => {
                calls.push(['lean']);
                return { exec: async () => row };
              },
            };
          },
        };
      },
    });

    await expect(adapter.readInviterLink(FRIEND.toHexString())).resolves.toBe(
      row,
    );
    expect(calls).toEqual([
      ['findById', FRIEND],
      ['select', '_id referred_by merged_into_user_id'],
      ['lean'],
    ]);
  });

  it('reads nothing for a value that is not an account id', async () => {
    const findById = jest.fn();
    const adapter = adapterWith({ findById });

    await expect(adapter.readInviterLink('not-an-id')).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });

  it('takes back only the inviter it wrote', async () => {
    const updateOne = jest
      .fn()
      .mockResolvedValueOnce({ modifiedCount: 1 })
      .mockResolvedValueOnce({ modifiedCount: 0 });
    const adapter = adapterWith({ updateOne });

    await expect(adapter.clearInviterIfStill(FRIEND, INVITER)).resolves.toBe(
      true,
    );
    await expect(adapter.clearInviterIfStill(FRIEND, INVITER)).resolves.toBe(
      false,
    );
    expect(updateOne).toHaveBeenNthCalledWith(
      1,
      { _id: FRIEND, referred_by: INVITER },
      { $unset: { referred_by: '' } },
    );
  });

  /*
   * The repair never writes to a closed (merged) account (#9000, CodeRabbit
   * on #9003 round 4), so the read leaves every member holding a merge
   * pointer out before the limit: a stored null or no pointer, never an
   * array (`{ field: null }` alone matches an array that holds null; round 5,
   * proved on a real server in referral-reconcile.merged-window.mongo.spec).
   * Otherwise they would hold the same places every night and hide the open
   * friends behind them.
   */
  it('leaves merged members out before the limit', async () => {
    const ids = [1, 2].map(() => new Types.ObjectId());
    const calls: unknown[] = [];
    const adapter = adapterWith({
      find: (filter: unknown) => {
        calls.push(['find', filter]);
        return {
          limit: (count: number) => {
            calls.push(['limit', count]);
            return { lean: () => ({ exec: async () => [] }) };
          },
        };
      },
    });

    await adapter.findUsersWithoutInviter(ids, 10);

    expect(calls).toEqual([
      [
        'find',
        {
          _id: { $in: ids },
          $or: NO_INVITER_YET,
          merged_into_user_id: { $eq: null, $not: { $type: 'array' } },
        },
      ],
      ['limit', 10],
    ]);
  });

  /*
   * A row that still arrives keeps its merge pointer as stored (an id, a
   * value that is not one, or a stored null), so the repair's own check
   * skips it (#9000, round 3). A row that never held one carries none.
   */
  it('passes each candidate merge pointer through as stored', async () => {
    const kept = new Types.ObjectId();
    const ids = [1, 2, 3, 4].map(() => new Types.ObjectId());
    const rows = [
      { _id: ids[0], referred_by: '', merged_into_user_id: kept },
      {
        _id: ids[1],
        referred_by: '',
        merged_into_user_id: 'closed by support',
      },
      { _id: ids[2], referred_by: '', merged_into_user_id: null },
      { _id: ids[3], referred_by: '' },
    ];
    const adapter = adapterWith({
      find: () => ({
        limit: () => ({ lean: () => ({ exec: async () => rows }) }),
      }),
    });

    const found = await adapter.findUsersWithoutInviter(ids, 10);

    expect(found.map((row) => row.merged_into_user_id)).toEqual([
      kept,
      'closed by support',
      null,
      undefined,
    ]);
  });
});
