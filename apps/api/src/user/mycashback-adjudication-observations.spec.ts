import { Types } from 'mongoose';

import {
  claimantPhoneVariants,
  observeMyCashbackAccount,
  type MyCashbackObservationModels,
} from './mycashback-adjudication-observations';

const ACCOUNT = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'aaaaaaaaaaaaaaaaaaaaaaa2';

function lean<T>(value: T) {
  const query = {
    select: () => query,
    lean: async () => value,
  };
  return query;
}

function models(input: {
  account: Record<string, unknown> | null;
  owner?: string | null;
  claimants?: string[];
  settled?: Array<{ userId: string; mycashbackId: string }>;
}) {
  const find = jest.fn(() =>
    lean(
      (input.claimants ?? []).map((id) => ({ _id: new Types.ObjectId(id) })),
    ),
  );
  const aggregate = jest.fn(async () =>
    (input.settled ?? []).map((row) => ({
      userId: new Types.ObjectId(row.userId),
      mycashbackId: new Types.ObjectId(row.mycashbackId),
      currency: 'THB',
      statuses: ['approved'],
      withdrawCount: 1,
      amountNet: 10,
    })),
  );
  const value: MyCashbackObservationModels = {
    users: {
      findById: () => lean(null),
      findOne: () => lean(input.owner ? { _id: input.owner } : null),
      find,
    },
    accounts: { findById: () => lean(input.account) },
    withdraws: { aggregate },
  };
  return { value, find, aggregate };
}

describe('observeMyCashbackAccount', () => {
  it('widens a 0… mobile to the +66 forms so a recycled number is caught', () => {
    const variants = claimantPhoneVariants('0812345678');
    expect(variants).toEqual(
      expect.arrayContaining(['0812345678', '+66812345678', '66812345678']),
    );
    expect(claimantPhoneVariants('+66812345678')).toContain('0812345678');
    expect(claimantPhoneVariants('')).toEqual([]);
  });

  it('reports no evidence for an unknown account', async () => {
    const { value } = models({ account: null });
    await expect(observeMyCashbackAccount(value, ACCOUNT)).resolves.toEqual({
      account: null,
      ownerUserId: null,
      contactClaimantUserIds: [],
      settledOwnerUserIds: [],
      settledGroups: [],
    });
  });

  it('returns both claimants, the owner and settled owners, narrowed to this account', async () => {
    const { value, find, aggregate } = models({
      account: { _id: ACCOUNT, phoneNumber: '0812345678', email: 'x@y.co' },
      owner: null,
      claimants: [B, A],
      settled: [{ userId: A, mycashbackId: ACCOUNT }],
    });
    const result = await observeMyCashbackAccount(value, ACCOUNT);

    expect(result.contactClaimantUserIds).toEqual([A, B]);
    expect(result.settledOwnerUserIds).toEqual([A]);
    expect(result.settledGroups).toHaveLength(1);
    expect(result.ownerUserId).toBeNull();

    const filter = (
      find.mock.calls[0] as unknown as [Record<string, unknown>]
    )[0];
    expect(JSON.stringify(filter)).toContain('+66812345678');
    expect(JSON.stringify(filter)).toContain('^x@y\\\\.co$');
    const pipeline = (aggregate.mock.calls[0] as unknown as [unknown[]])[0];
    expect(pipeline[0]).toEqual({
      $match: {
        mycashback_id: { $in: [new Types.ObjectId(ACCOUNT), ACCOUNT] },
      },
    });
  });
});
