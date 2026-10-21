import {
  MEMBER_WITHDRAW_FIELDS,
  toMemberListCheck,
  toMemberWithdraw,
  toMemberWithdrawCommand,
  toMemberWithdrawDetail,
  toMemberWithdrawPage,
} from './member-withdraw';
import { model, models } from 'mongoose';
import { WithdrawSchema } from './schemas/withdraw.schema';
import {
  STAFF_ONLY_MARKER,
  STAFF_ONLY_WITHDRAW_FIELDS,
  storedListCheck,
  storedWithdraw,
} from 'src/test-support/stored-withdraw';

function serialised(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

describe('toMemberWithdraw', () => {
  it('given a stored row > then only the allowlisted fields remain', () => {
    const projected = toMemberWithdraw(storedWithdraw());

    expect(Object.keys(projected).sort()).toEqual(
      [...MEMBER_WITHDRAW_FIELDS].sort(),
    );
  });

  it('given admin notes, admin ids and signing internals > then none reach the JSON', () => {
    const json = JSON.stringify(toMemberWithdraw(storedWithdraw()));

    expect(json).not.toContain(STAFF_ONLY_MARKER);
    for (const field of STAFF_ONLY_WITHDRAW_FIELDS) {
      expect(json).not.toContain(`"${field}"`);
    }
    for (const field of ['user_id', 'updated_by', '__v', 'conversion_id']) {
      expect(json).not.toContain(`"${field}"`);
    }
  });

  it('given a stored row > then each kept value serialises exactly as before', () => {
    const row = storedWithdraw();
    const before = serialised(row);
    const after = serialised(toMemberWithdraw(row));

    for (const field of MEMBER_WITHDRAW_FIELDS) {
      expect(after[field]).toEqual(before[field]);
    }
    expect(after).toMatchObject({
      _id: '6a1000000000000000000001',
      amount_net: 1230.25,
      amount_total: 1250.5,
      createdAt: '2026-10-01T03:04:05.000Z',
    });
  });

  it('given a missing amount_net or createdAt > then it stays missing (no 0 or empty string)', () => {
    const projected = toMemberWithdraw(
      storedWithdraw({ amount_net: undefined, createdAt: undefined }),
    );

    expect(projected).not.toHaveProperty('amount_net');
    expect(projected).not.toHaveProperty('createdAt');
    expect(projected.amount_total).toBe(1250.5);
  });

  it('given a field added to the schema later > then it stays private', () => {
    const projected = toMemberWithdraw(
      storedWithdraw({ reviewer_comment: 'internal' }),
    );

    expect(projected).not.toHaveProperty('reviewer_comment');
  });
});

describe('toMemberWithdrawDetail', () => {
  it('given no row (not found, or not owned by the member) > then null', () => {
    expect(toMemberWithdrawDetail(null)).toBeNull();
  });

  it('given a row > then the member projection', () => {
    expect(toMemberWithdrawDetail(storedWithdraw())).toEqual(
      toMemberWithdraw(storedWithdraw()),
    );
  });
});

describe('toMemberListCheck', () => {
  it('given the full list-check result > then every other key is passed through untouched', () => {
    const full = storedListCheck();
    const member = toMemberListCheck(full);

    for (const key of Object.keys(full)) {
      if (key === 'withdrawList') continue;
      expect(member[key as keyof typeof member]).toBe(
        full[key as keyof typeof full],
      );
    }
  });

  it('given the full list-check result > then the withdraw rows keep their count, order and amounts', () => {
    const full = storedListCheck();
    const member = toMemberListCheck(full);

    expect(member.withdrawList).toHaveLength(full.withdrawList.length);
    member.withdrawList.forEach((row, i) => {
      const stored = full.withdrawList[i];
      expect(row._id).toBe(stored._id);
      expect(row.status).toBe(stored.status);
      expect(row.currency).toBe(stored.currency);
      expect(row.amount_net).toBe(stored.amount_net);
      expect(row.amount_total).toBe(stored.amount_total);
    });
  });

  it('given a MyCashback-only shell with no rows > then an empty list', () => {
    expect(toMemberListCheck({ withdrawList: [] }).withdrawList).toEqual([]);
  });

  // #3131 — the reason type says why a store refused an order, so the
  // partner's own note on that row is admin-only. It goes from both places the
  // row appears; amounts and every other row stay as they are.
  it('given a typed rejected order > then the partner note is removed from the conversions and the status buckets', () => {
    const full = storedListCheck();
    const rejected = {
      _id: 'r1',
      conversion_status: 'rejected',
      affiliate_remarks: 'Not match with advertiser report',
      rejection_reason_type: 'shop_cant_find',
      payoutNew: 170.13,
    };
    const orderCode = {
      _id: 'r2',
      conversion_status: 'rejected',
      affiliate_remarks: 'QXK680118',
      rejection_reason_type: 'other',
    };
    const untyped = {
      _id: 'p1',
      conversion_status: 'pending',
      affiliate_remarks: 'Lipstick set 3 colours',
      rejection_reason_type: null,
    };
    const input = {
      ...full,
      allConversions: [rejected, orderCode, untyped],
      data: {
        rejected: { count: 2, totalPayout: 0, items: [rejected, orderCode] },
        pending: { count: 1, totalPayout: 0, items: [untyped] },
      },
    };

    const member = toMemberListCheck(input);

    const rows = member.allConversions as Record<string, unknown>[];
    expect(rows[0]).toEqual({
      _id: 'r1',
      conversion_status: 'rejected',
      rejection_reason_type: 'shop_cant_find',
      payoutNew: 170.13,
    });
    // An order code is data (the Order ID), not a note.
    expect(rows[1]).toBe(orderCode);
    expect(rows[2]).toBe(untyped);
    const buckets = member.data as Record<
      string,
      { count: number; items: Record<string, unknown>[] }
    >;
    expect(buckets.rejected.count).toBe(2);
    expect(buckets.rejected.items[0]).not.toHaveProperty('affiliate_remarks');
    expect(buckets.pending).toBe(input.data.pending);
    // The admin-side object is never mutated.
    expect(rejected.affiliate_remarks).toBe('Not match with advertiser report');
  });
});

describe('toMemberWithdrawPage', () => {
  it('given a page of rows > then counters stay and rows are projected', () => {
    const page = {
      data: [storedWithdraw()],
      pagination: { total: 1, page: 1, limit: 10, totalPages: 1 },
      totalAmount: 1230.25,
      pending: 0,
      approved: 0,
      rejected: 1,
    };
    const member = toMemberWithdrawPage(page);

    expect(member.pagination).toBe(page.pagination);
    expect(member.totalAmount).toBe(1230.25);
    expect(member.rejected).toBe(1);
    expect(member.data).toEqual([toMemberWithdraw(storedWithdraw())]);
    expect(JSON.stringify(member)).not.toContain(STAFF_ONLY_MARKER);
  });
});

// The create routes (POST /withdraw, /withdraw/bank-transfer,
// /withdraw/request-manual) answer with an envelope around the stored record.
// An idempotent retry can return an older row that already carries staff
// notes and admin ids, so the record is projected like the reads.
describe('toMemberWithdrawCommand', () => {
  it('given the create envelope > then message, status and reused stay and the record is projected', () => {
    const response = {
      message: 'Withdraw request created',
      data: storedWithdraw(),
      status: 'success',
      reused: true,
    };
    const member = toMemberWithdrawCommand(response);

    expect(member.message).toBe('Withdraw request created');
    expect(member.status).toBe('success');
    expect(member.reused).toBe(true);
    expect(member.data).toEqual(toMemberWithdraw(storedWithdraw()));
    expect(JSON.stringify(member)).not.toContain(STAFF_ONLY_MARKER);
  });

  it('given the manual request envelope > then success and reused stay', () => {
    const member = toMemberWithdrawCommand({
      success: true,
      data: storedWithdraw({ status: 'pending' }),
      reused: false,
    });

    expect(member).toMatchObject({ success: true, reused: false });
    expect(member.data).toMatchObject({ status: 'pending' });
    expect(JSON.stringify(member)).not.toContain(STAFF_ONLY_MARKER);
  });

  it('given a still-processing envelope > then the processing status is kept', () => {
    const member = toMemberWithdrawCommand({
      message: 'Withdraw request is still processing',
      data: storedWithdraw({ status: 'pending' }),
      status: 'processing',
      reused: true,
    });

    expect(member.status).toBe('processing');
    expect(JSON.stringify(member)).not.toContain(STAFF_ONLY_MARKER);
  });

  it('given the JSON the app receives > then it still passes the app confirmation check (_id and status strings)', () => {
    const json = serialised(
      toMemberWithdrawCommand({
        message: 'Withdraw request created',
        data: storedWithdraw({ status: 'pending' }),
        status: 'success',
        reused: false,
      }),
    );
    const record = json.data as Record<string, unknown>;

    expect(json.status).toBe('success');
    expect(record._id).toBe('6a1000000000000000000001');
    expect(record.status).toBe('pending');
  });

  it('given a Mongoose document (what the create routes return) > then only the allowlisted fields remain', () => {
    const WithdrawModel =
      models.MemberWithdrawProjectionSpec ??
      model('MemberWithdrawProjectionSpec', WithdrawSchema);
    const doc = new WithdrawModel(storedWithdraw({ status: 'pending' }));

    const json = serialised(
      toMemberWithdrawCommand({ success: true, data: doc, reused: true }),
    );
    const record = json.data as Record<string, unknown>;

    expect(record._id).toBe('6a1000000000000000000001');
    expect(record.status).toBe('pending');
    expect(record.amount_net).toBe(1230.25);
    for (const key of Object.keys(record)) {
      expect(MEMBER_WITHDRAW_FIELDS).toContain(key);
    }
    expect(JSON.stringify(json)).not.toContain(STAFF_ONLY_MARKER);
  });

  it('given a bare record with no envelope > then it is projected too', () => {
    const member = toMemberWithdrawCommand(storedWithdraw());

    expect(JSON.stringify(member)).not.toContain(STAFF_ONLY_MARKER);
    expect(member).toMatchObject({ status: 'awaiting_payout_details' });
  });
});
