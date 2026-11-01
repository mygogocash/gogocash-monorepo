import { Types } from 'mongoose';

/**
 * Every value here that only staff or the server may see contains this marker,
 * so a test can assert on the serialised response that none of them got out,
 * whatever key a future change might move them to.
 */
export const STAFF_ONLY_MARKER = 'STAFF-ONLY';

/** Admin and internal withdraw fields a member response must never carry. */
export const STAFF_ONLY_WITHDRAW_FIELDS = [
  'admin_flag_reason',
  'rejection_reason',
  'flag_reason',
  'approved_by',
  'paid_by',
  'payout_correction_requested_by',
  'payout_correction_previous_account_number',
  'payout_correction_previous_account_name',
  'payout_correction_previous_bank_name',
  'authorization_signature',
  'authorization_request_hash',
  'authorization_amount_atomic',
  'authorization_conversion_hash',
  'authorization_contract',
  'idempotency_key',
  'idempotency_effect_hash',
  'chain_record_lease_owner',
  'chain_record_broadcast_hash',
  'mycashback_void_reason',
  'coupon_code',
  // #3113: a returned transfer's admin-only reason, evidence and admin id.
  'returned_by',
  'return_reason',
  'return_evidence_file',
] as const;

/**
 * A withdraw row as Mongo returns it, with an admin note, a rejection reason,
 * admin ids and signing and command internals all set. `updated_by` is not in
 * the schema; it stands for a legacy row or an audit field added later, which
 * an allowlist drops by default.
 */
export function storedWithdraw(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('6a1000000000000000000001'),
    user_id: new Types.ObjectId('6a10000000000000000000aa'),
    status: 'awaiting_payout_details',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 1250.5,
    amount_net: 1230.25,
    percent_fee: 0,
    rate: 1,
    bank_name: 'SCB',
    account_number: '1234567890',
    account_name: 'Chan Thana',
    address: '',
    tx_hash: '',
    conversion_id: [101, 102],
    market: 'TH',
    withdraw_mode: 'auto',
    payout_correction_fields: ['account_number'],
    payout_correction_note:
      'The account number does not match the name on the account.',
    payout_correction_requested_at: new Date('2026-10-03T01:00:00.000Z'),
    // #3473: due 19 Oct 00:00 Bangkok, so the last day is 18 Oct.
    payout_correction_expires_at: new Date('2026-10-18T17:00:00.000Z'),
    payout_correction_requested_by: `admin-${STAFF_ONLY_MARKER}-corrector`,
    payout_correction_previous_account_number: `${STAFF_ONLY_MARKER}-0000`,
    payout_correction_previous_account_name: `${STAFF_ONLY_MARKER} old name`,
    payout_correction_previous_bank_name: `${STAFF_ONLY_MARKER} old bank`,
    flagged: true,
    flag_reason: `${STAFF_ONLY_MARKER} amount_out_of_range`,
    admin_flag_reason: `${STAFF_ONLY_MARKER} checking with the bank first`,
    rejection_reason: `${STAFF_ONLY_MARKER} name did not match`,
    returned_by: `admin-${STAFF_ONLY_MARKER}-returner`,
    return_reason: `${STAFF_ONLY_MARKER} bank sent it back`,
    return_evidence_file: `${STAFF_ONLY_MARKER}-return-evidence.png`,
    return_fixed_at: null,
    approved_by: `admin-${STAFF_ONLY_MARKER}-approver`,
    approved_at: new Date('2026-10-04T01:00:00.000Z'),
    paid_by: `admin-${STAFF_ONLY_MARKER}-payer`,
    paid_at: new Date('2026-10-05T01:00:00.000Z'),
    authorization_state: 'issued',
    authorization_signature: `0x${STAFF_ONLY_MARKER}-signature`,
    authorization_request_hash: `${STAFF_ONLY_MARKER}-request-hash`,
    authorization_amount_atomic: `${STAFF_ONLY_MARKER}-1230250000`,
    authorization_conversion_hash: `${STAFF_ONLY_MARKER}-conversion-hash`,
    authorization_contract: `0x${STAFF_ONLY_MARKER}-contract`,
    authorization_slot_active: true,
    idempotency_key: `${STAFF_ONLY_MARKER}-command-key`,
    idempotency_effect_hash: `${STAFF_ONLY_MARKER}-effect-hash`,
    chain_record_state: 'recorded',
    chain_record_lease_owner: `${STAFF_ONLY_MARKER}-worker-1`,
    chain_record_broadcast_hash: `0x${STAFF_ONLY_MARKER}-broadcast`,
    mycashback_id: [],
    mycashback_voided_at: null,
    mycashback_void_reason: `${STAFF_ONLY_MARKER} contested link`,
    withdraw_fee_base: 20,
    withdraw_fee_discount: 20,
    withdraw_fee_final: 0,
    coupon_code: `${STAFF_ONLY_MARKER}COUPON`,
    updated_by: `admin-${STAFF_ONLY_MARKER}-legacy`,
    createdAt: new Date('2026-10-01T03:04:05.000Z'),
    updatedAt: new Date('2026-10-02T03:04:05.000Z'),
    __v: 0,
    ...overrides,
  };
}

/**
 * The staff-only fields the PDPA export discloses to their owner: the coupon on
 * the payout and the account details the member had before a correction. The
 * rejection and return reasons are operator notes written in the admin, so they
 * are not disclosed (founder decision 2026-10-25, revised the same day).
 */
const PDPA_DISCLOSED_WITHDRAW_FIELDS = [
  'coupon_code',
  'payout_correction_previous_account_number',
  'payout_correction_previous_account_name',
  'payout_correction_previous_bank_name',
] as const;

const disclosed: readonly string[] = PDPA_DISCLOSED_WITHDRAW_FIELDS;

/** Staff-only fields the PDPA export must never disclose. */
export const PDPA_FORBIDDEN_WITHDRAW_FIELDS: readonly string[] =
  STAFF_ONLY_WITHDRAW_FIELDS.filter((field) => !disclosed.includes(field));

/**
 * A withdraw row for the PDPA export tests. The four disclosed fields carry
 * plain values, so a test can assert that they reach the owner. The two
 * operator notes carry plain values too, so a test can assert that they do not,
 * while every other staff marker stays set and must not.
 *
 * The four never-exported fields (`slip_file`, `tx_hash_record`, `coupon_id`
 * and `gogopass_benefit_slot`) are set too, with the staff marker in the two
 * string values. Without them the never-exported checks pass for any
 * projection, so they must be present for those checks to be able to fail.
 * They stay out of `storedWithdraw()`, which other suites use.
 */
export function pdpaStoredWithdraw(o: Record<string, unknown> = {}) {
  return storedWithdraw({
    chain: 'CELO',
    rejection_reason: 'Name did not match',
    return_reason: 'Account closed',
    coupon_code: 'FREEFEE',
    payout_correction_previous_account_number: '000-1-11111-1',
    payout_correction_previous_account_name: 'Old Name',
    payout_correction_previous_bank_name: 'Old Bank',
    slip_file: `${STAFF_ONLY_MARKER}-slip.png`,
    tx_hash_record: `0x${STAFF_ONLY_MARKER}-record`,
    coupon_id: new Types.ObjectId('6a10000000000000000000c1'),
    gogopass_benefit_slot: 1,
    ...o,
  });
}

/**
 * What `listCheckWithdrawNew` returns, trimmed to the keys the member app and
 * the admin page read, with three withdraw rows: a correction request, a paid
 * crypto payout and a pending row whose `amount_net` is missing (the app then
 * falls back to `amount_total`).
 */
export function storedListCheck() {
  return {
    totalsByStatusAndCurrency: [
      {
        status: 'approved',
        count: 2,
        totalPayout: 300.75,
        currencyBreakdown: [
          {
            currency: 'THB',
            amount: 300.75,
            usdAmount: 8.5,
            thbAmount: 300.75,
          },
        ],
        totalUSD: 8.5,
        totalTHB: 300.75,
      },
      {
        status: 'pending',
        count: 1,
        totalPayout: 45.1,
        currencyBreakdown: [
          { currency: 'THB', amount: 45.1, usdAmount: 1.27, thbAmount: 45.1 },
        ],
        totalUSD: 1.27,
        totalTHB: 45.1,
      },
    ],
    data: {},
    fee: { system: 20, max_cap: 100, fee_withdraw_thb: 20 },
    withdrawList: [
      storedWithdraw(),
      storedWithdraw({
        _id: new Types.ObjectId('6a1000000000000000000002'),
        status: 'paid',
        method: 'metamask',
        currency: 'USDT',
        amount_total: 12.5,
        amount_net: 12.25,
        bank_name: undefined,
        account_number: undefined,
        account_name: undefined,
        address: '0x00000000000000000000000000000000000000aa',
        tx_hash: '0x' + 'b'.repeat(64),
        payout_correction_fields: undefined,
        payout_correction_note: undefined,
        createdAt: new Date('2026-09-20T03:04:05.000Z'),
      }),
      storedWithdraw({
        _id: new Types.ObjectId('6a1000000000000000000003'),
        status: ' Pending ',
        amount_net: undefined,
        amount_total: 499.99,
        payout_correction_fields: undefined,
        payout_correction_note: undefined,
        createdAt: undefined,
        updatedAt: new Date('2026-09-10T03:04:05.000Z'),
      }),
    ],
    withdrawMethods: [],
    withdrawSumByCurrency: {
      pending: { THB: { netAmount: 499.99, count: 1 } },
      approved: { USDT: { netAmount: 12.25, count: 1 } },
    },
    allConversions: [
      {
        _id: new Types.ObjectId('6a2000000000000000000001'),
        conversion_id: 9001,
        conversion_status: 'approved',
        currency: 'THB',
        datetime_conversion: '2026-09-25T00:00:00.000Z',
        offer_name: 'Agoda',
        offer_name_display: 'Agoda',
        payoutNew: 300.75,
      },
    ],
    user: { _id: '6a10000000000000000000aa', email: 'member@example.com' },
    withdrawSumThbApproved: { netAmount: 433.62, count: 1 },
    withdrawSumUsdApproved: { netAmount: 12.25, count: 1 },
    withdrawSumThbPending: { netAmount: 499.99, count: 1 },
    withdrawSumUsdPending: { netAmount: 14.12, count: 1 },
    withdrawFeeSumThbApproved: { feeAmount: 8.96, count: 1 },
    withdrawSumThbInProgress: { grossAmount: 1729.99, count: 2 },
    walletAdjustmentSumThb: { netAmount: -6.36, count: 1 },
  };
}
