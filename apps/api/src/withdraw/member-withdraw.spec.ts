import {
  MEMBER_WITHDRAW_FIELDS,
  PDPA_WITHDRAW_EXPORT_FIELDS,
  toMemberCheckWithdraw,
  toMemberListCheck,
  toMemberWithdraw,
  toMemberWithdrawCommand,
  toMemberWithdrawDetail,
  toMemberWithdrawPage,
  toPdpaWithdraw,
} from './member-withdraw';
import { model, models } from 'mongoose';
import { WithdrawSchema } from './schemas/withdraw.schema';
import {
  PDPA_FORBIDDEN_WITHDRAW_FIELDS,
  pdpaStoredWithdraw,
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

describe('toMemberCheckWithdraw', () => {
  // A joined row as `checkWithdraw` returns it: each approved conversion carries
  // its whole offer document, and the raw partner links live in that document
  // (#3130).
  const joinedRow = () => ({
    conversion_id: 'c1',
    payout: 10,
    max_cap: 5,
    offer: {
      offer_id: 1,
      product_type: [
        {
          name: 'Oppo',
          deeplink: 'https://invl.us/raw-1',
          tracking_link: 'https://invl.us/raw-1',
        },
      ],
      tracking_link: 'https://invl.us/raw-2',
    },
  });

  // A stored conversion row as `checkWithdraw` returns it: the purchase's
  // identity plus every field the member must not see (#3130). The postback,
  // the staff stamps and the partner link are written so that a leak shows up
  // in the JSON.
  const storedCheckRow = () => ({
    conversion_id: 'c1',
    offer_id: 1,
    offer_name: 'Oppo',
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: '2026-10-01T03:04:05.000Z',
    raw: {
      claim_attached_by: 'staff-1',
      release_note: 'note',
      url: 'https://invl.us/raw-1',
    },
    flag_reason: 'unmatched_attribution',
    admin_flag_reason: 'x',
    affiliate_remarks: 'y',
    payout: 10,
    terms_fee_percent: 30,
    terms_max_cap: 50,
    catalog_max_cap: 70,
    aff_sub1: 'u1',
    adv_sub1: 'o1',
    offer: { tracking_link: 'https://invl.us/raw-2' },
    future_field: 1,
  });

  /** A stored row the `$unwind` left without the joined offer (no offer match). */
  const storedCheckRowWithoutOffer = () => {
    const row: Partial<ReturnType<typeof storedCheckRow>> = storedCheckRow();
    delete row.offer;
    return row;
  };

  it('given approved rows joined to an offer > then the rows come back with the purchase identity only', () => {
    const member = toMemberCheckWithdraw({
      totalPayoutTHB: 100,
      data: [joinedRow()],
    });

    expect(member.data).toEqual([{ conversion_id: 'c1' }]);
  });

  it('given a stored row with private fields > then only the six purchase fields remain', () => {
    const member = toMemberCheckWithdraw({
      totalPayoutTHB: 100,
      data: [storedCheckRow(), storedCheckRowWithoutOffer()],
    });
    const rows = member.data as Record<string, unknown>[];

    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        'conversion_id',
        'conversion_status',
        'currency',
        'datetime_conversion',
        'offer_id',
        'offer_name',
      ]);
      expect(row).toEqual({
        conversion_id: 'c1',
        offer_id: 1,
        offer_name: 'Oppo',
        currency: 'THB',
        conversion_status: 'approved',
        datetime_conversion: '2026-10-01T03:04:05.000Z',
      });
    }
  });

  it('given a stored row with private fields > then no postback, staff note, flag or partner link reaches the JSON', () => {
    const json = JSON.stringify(
      toMemberCheckWithdraw({ totalPayoutTHB: 100, data: [storedCheckRow()] }),
    );

    expect(json).not.toContain('invl.us');
    expect(json).not.toContain('staff-1');
    expect(json).not.toContain('release_note');
    expect(json).not.toContain('unmatched_attribution');
  });

  it('given the top-level totals and fee > then they come back unchanged', () => {
    const fee = { system: 30 };
    const member = toMemberCheckWithdraw({
      netAmountTHB: 100,
      totalPayoutTHB: 120,
      fee,
      data: [storedCheckRow()],
    });

    expect(member).toMatchObject({ netAmountTHB: 100, totalPayoutTHB: 120 });
    expect(member.fee).toBe(fee);
  });

  it('given the withdrawal processing time on fee > then both days come back unchanged', () => {
    const fee = {
      system: 30,
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    };
    const member = toMemberCheckWithdraw({
      netAmountTHB: 100,
      totalPayoutTHB: 120,
      fee,
      data: [storedCheckRow()],
    });

    expect(member.fee).toBe(fee);
    expect(member.fee).toMatchObject({
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    });
  });

  it('given a field that is undefined on the row > then that key stays absent', () => {
    const member = toMemberCheckWithdraw({
      data: [{ conversion_id: 'c1', offer_name: undefined }],
    });
    const rows = member.data as Record<string, unknown>[];

    expect(Object.keys(rows[0])).toEqual(['conversion_id']);
  });

  it('given the input rows > then the input is never mutated', () => {
    const input = {
      totalPayoutTHB: 100,
      data: [storedCheckRow(), joinedRow()],
    };
    const before = structuredClone(input);

    toMemberCheckWithdraw(input);

    expect(input).toEqual(before);
  });

  it('given a result without data > then it comes back as given', () => {
    const result: { totalPayoutTHB: number; data?: unknown } = {
      totalPayoutTHB: 100,
    };

    expect(toMemberCheckWithdraw(result)).toBe(result);
  });

  it('given approved rows joined to an offer > then no partner link reaches the JSON', () => {
    const json = JSON.stringify(
      toMemberCheckWithdraw({ totalPayoutTHB: 100, data: [joinedRow()] }),
    );

    expect(json).not.toContain('invl.us');
    expect(json).not.toContain('"offer"');
  });

  it('given approved rows > then the row count, conversion_id and totalPayoutTHB are unchanged', () => {
    const member = toMemberCheckWithdraw({
      totalPayoutTHB: 100,
      data: [joinedRow()],
    });
    const rows = member.data as Record<string, unknown>[];

    expect(member.totalPayoutTHB).toBe(100);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ conversion_id: 'c1' });
  });

  it('given data that is not an array > then it passes through untouched', () => {
    const data = { total: 2 };

    expect(toMemberCheckWithdraw({ totalPayoutTHB: 100, data }).data).toBe(
      data,
    );
  });

  it('given a row that is not an object > then it passes through unchanged', () => {
    const member = toMemberCheckWithdraw({ data: [null, 'c1', 7] });

    expect(member.data).toEqual([null, 'c1', 7]);
  });

  it('given a null row between two rows > then the row count is unchanged and the null passes through', () => {
    const member = toMemberCheckWithdraw({
      data: [storedCheckRow(), null, storedCheckRow()],
    });
    const rows = member.data as unknown[];

    expect(rows).toHaveLength(3);
    expect(rows[1]).toBeNull();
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

// The PDPA data export's withdrawal projection (founder decision 2026-10-25,
// revised the same day): the operator's rejection and return reasons stay out.
describe('toPdpaWithdraw', () => {
  // A literal, sorted list owned by this test. The expectation must not come
  // from the production constant that the tests check.
  const EXPORTED_FIELDS = [
    '_id',
    'account_name',
    'account_number',
    'address',
    'amount_net',
    'amount_total',
    'approved_at',
    'bank_name',
    'chain',
    'conversion_id',
    'coupon_code',
    'createdAt',
    'currency',
    'gogopass_benefit_period_end',
    'gogopass_benefit_period_start',
    'gogopass_fee_waiver',
    'market',
    'method',
    'paid_at',
    'payout_correction_corrected_at',
    'payout_correction_expires_at',
    'payout_correction_fields',
    'payout_correction_note',
    'payout_correction_previous_account_name',
    'payout_correction_previous_account_number',
    'payout_correction_previous_bank_name',
    'payout_correction_requested_at',
    'percent_fee',
    'rate',
    'return_fixed_at',
    'returned_at',
    'status',
    'tx_hash',
    'updatedAt',
    'withdraw_fee_base',
    'withdraw_fee_discount',
    'withdraw_fee_final',
  ];

  it('given a stored row > then exactly the PDPA allowlist remains', () => {
    const row = pdpaStoredWithdraw({
      _id: '6a1000000000000000000009',
      status: 'paid',
      method: 'bank_transfer',
      currency: 'THB',
      amount_net: 1230.25,
      amount_total: 1250.5,
      bank_name: 'SCB',
      account_number: '1234567890',
      account_name: 'Chan Thana',
      payout_correction_fields: ['account_number'],
      payout_correction_note: 'The account number does not match the name.',
      return_fixed_at: new Date('2026-10-07T01:00:00.000Z'),
      createdAt: new Date('2026-10-01T03:04:05.000Z'),
      updatedAt: new Date('2026-10-02T03:04:05.000Z'),
      tx_hash: `0x${'a'.repeat(64)}`,
      chain: 'CELO',
      address: '0x00000000000000000000000000000000000000bb',
      paid_at: new Date('2026-10-05T01:00:00.000Z'),
      rate: 1,
      market: 'TH',
      withdraw_fee_base: 20,
      withdraw_fee_discount: 20,
      withdraw_fee_final: 0,
      coupon_code: 'FREEFEE',
      rejection_reason: 'Name did not match',
      return_reason: 'Account closed',
      percent_fee: 0,
      approved_at: new Date('2026-10-04T01:00:00.000Z'),
      returned_at: new Date('2026-10-06T01:00:00.000Z'),
      gogopass_fee_waiver: 20,
      gogopass_benefit_period_start: new Date('2026-10-01T00:00:00.000Z'),
      gogopass_benefit_period_end: new Date('2026-10-31T00:00:00.000Z'),
      payout_correction_requested_at: new Date('2026-10-03T01:00:00.000Z'),
      payout_correction_corrected_at: new Date('2026-10-03T02:00:00.000Z'),
      conversion_id: [101, 102],
      payout_correction_previous_account_number: '000-1-11111-1',
      payout_correction_previous_account_name: 'Old Name',
      payout_correction_previous_bank_name: 'Old Bank',
    });

    expect(Object.keys(toPdpaWithdraw(row)).sort()).toEqual(EXPORTED_FIELDS);
  });

  it('given staff ids, flags and signing internals > then none reach the JSON', () => {
    const json = JSON.stringify(toPdpaWithdraw(pdpaStoredWithdraw()));

    expect(json).not.toContain(STAFF_ONLY_MARKER);
    for (const field of [
      ...PDPA_FORBIDDEN_WITHDRAW_FIELDS,
      'user_id',
      'updated_by',
      '__v',
      'flagged',
      'slip_file',
      'tx_hash_record',
      'withdraw_mode',
      'mycashback_id',
      'coupon_id',
      'gogopass_benefit_slot',
      'return_evidence_file',
    ]) {
      expect(json).not.toContain(`"${field}"`);
    }
  });

  it('given a field added to the schema later > then it stays private', () => {
    const projected = toPdpaWithdraw(
      pdpaStoredWithdraw({ future_internal_field: 'x' }),
    );

    expect(projected).not.toHaveProperty('future_internal_field');
  });

  it('given the operator rejection and return notes > then neither reaches the export', () => {
    const projected = toPdpaWithdraw(pdpaStoredWithdraw());

    expect(projected).not.toHaveProperty('rejection_reason');
    expect(projected).not.toHaveProperty('return_reason');
    expect(JSON.stringify(projected)).not.toContain('Name did not match');
    expect(JSON.stringify(projected)).not.toContain('Account closed');
  });

  it('the PDPA forbidden list names both operator notes', () => {
    expect(PDPA_FORBIDDEN_WITHDRAW_FIELDS).toEqual(
      expect.arrayContaining(['rejection_reason', 'return_reason']),
    );
  });

  // The production allowlist, written out here. A field added to
  // PDPA_WITHDRAW_EXPORT_FIELDS fails this test until the list is updated on
  // purpose, even when no fixture sets that field.
  it('the PDPA export allowlist is exactly the literal list', () => {
    expect([...PDPA_WITHDRAW_EXPORT_FIELDS]).toEqual([
      '_id',
      'status',
      'method',
      'currency',
      'amount_net',
      'amount_total',
      'bank_name',
      'account_number',
      'account_name',
      'payout_correction_fields',
      'payout_correction_note',
      'return_fixed_at',
      'payout_correction_expires_at',
      'createdAt',
      'updatedAt',
      'tx_hash',
      'chain',
      'address',
      'paid_at',
      'rate',
      'market',
      'withdraw_fee_base',
      'withdraw_fee_discount',
      'withdraw_fee_final',
      'coupon_code',
      'percent_fee',
      'approved_at',
      'returned_at',
      'gogopass_fee_waiver',
      'gogopass_benefit_period_start',
      'gogopass_benefit_period_end',
      'payout_correction_requested_at',
      'payout_correction_corrected_at',
      'conversion_id',
      'payout_correction_previous_account_number',
      'payout_correction_previous_account_name',
      'payout_correction_previous_bank_name',
    ]);
  });

  it('every exported field is a Withdraw schema path', () => {
    for (const field of EXPORTED_FIELDS) {
      if (['_id', 'createdAt', 'updatedAt'].includes(field)) continue;
      expect(WithdrawSchema.path(field)).toBeDefined();
    }
  });

  it('the app allowlist is unchanged', () => {
    expect([...MEMBER_WITHDRAW_FIELDS]).toEqual([
      '_id',
      'status',
      'method',
      'currency',
      'amount_net',
      'amount_total',
      'bank_name',
      'account_number',
      'account_name',
      'payout_correction_fields',
      'payout_correction_note',
      'return_fixed_at',
      'payout_correction_expires_at',
      'createdAt',
      'updatedAt',
    ]);
  });
});
