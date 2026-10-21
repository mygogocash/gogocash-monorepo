import {
  MEMBER_WITHDRAW_FIELDS,
  toMemberListCheck,
  toMemberWithdraw,
  toMemberWithdrawDetail,
  toMemberWithdrawPage,
} from './member-withdraw';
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
