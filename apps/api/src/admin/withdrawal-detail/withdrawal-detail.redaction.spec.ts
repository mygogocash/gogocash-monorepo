import { adminV2WithdrawalDetail } from '@gogocash/contracts';

/**
 * #5708 S18 slice 2: the redaction pin. A stored withdrawal carries the
 * member's account, name, phone, email, national id, address, slip and
 * tokens. The detail the agent receives keeps none of them. Money is cut
 * to 2 decimals. Days are Bangkok calendar days.
 */
const ID = '66f1c2a9e4b07d3a1c5e8f20';
const USER = '66f1c2a9e4b07d3a1c5e8f21';

const SECRETS = [
  '1234567890',
  '9876543210',
  'Somchai Rakdee',
  'somchai@example.com',
  '+66812345678',
  '1103700123456',
  '99/1 Sukhumvit Road',
  'https://cdn.example/slip.png',
  '0xabc123def4567890',
  'secret-token-value',
  'bearer-secret-token',
  'name did not match Somchai',
];

const ROW = {
  _id: ID,
  account_no: '1234567890',
  account_number: '9876543210',
  account_name: 'Somchai Rakdee',
  bank_name: 'Bangkok Bank',
  phone: '+66812345678',
  email: 'somchai@example.com',
  national_id: '1103700123456',
  promptpay_id: '1103700123456',
  address: '99/1 Sukhumvit Road',
  slip_file: 'https://cdn.example/slip.png',
  slip_url: 'https://cdn.example/slip.png',
  return_evidence_file: 'https://cdn.example/slip.png',
  tx_hash: '0xabc123def4567890',
  idempotency_key: 'secret-token-value',
  token: 'bearer-secret-token',
  rejection_reason: 'name did not match Somchai',
  admin_flag_reason: 'call +66812345678',
  payout_correction_previous_account_number: '9876543210',
  payout_correction_previous_account_name: 'Somchai Rakdee',
  user: { email: 'somchai@example.com', username: 'Somchai Rakdee' },
  status: 'pending',
  market: 'TH',
  method: 'bank_transfer',
  currency: 'thb',
  amount_total: 1500.759,
  amount_net: 1485.129,
  user_id: {
    _id: USER,
    email: 'somchai@example.com',
    username: 'Somchai Rakdee',
    phone: '+66812345678',
  },
  createdAt: new Date('2026-07-18T16:30:00.000Z'),
  updatedAt: new Date('2026-07-18T17:30:00.000Z'),
  flagged: false,
  rejection_code: 'payout_details_expired',
  withdraw_mode: 'auto',
  payout_correction_fields: [
    'account_number',
    '9876543210',
    'account_name',
    'note: Somchai Rakdee',
  ],
  payout_correction_expires_at: new Date('2026-08-01T17:00:00.000Z'),
  parent_withdraw_id: null,
};

describe('adminV2WithdrawalDetail redacts one withdrawal (#5708)', () => {
  const detail = adminV2WithdrawalDetail(ROW, 200.999);

  it('keeps the operational fields, cuts money to 2 decimals, and names Bangkok days', () => {
    expect(detail).toEqual({
      id: ID,
      status: 'pending',
      market: 'TH',
      method: 'bank_transfer',
      currency: 'THB',
      amount_total: 1500.75,
      amount_net: 1485.12,
      fee: 15.63,
      mycashback_amount: 200.99,
      user_id: USER,
      created_at: '2026-07-18T16:30:00.000Z',
      updated_at: '2026-07-18T17:30:00.000Z',
      created_day: '2026-07-18',
      updated_day: '2026-07-19',
      flagged: false,
      rejection_code: 'payout_details_expired',
      withdraw_mode: 'auto',
      payout_correction: {
        fields: ['account_number', 'account_name'],
        expires_day: '2026-08-02',
      },
    });
  });

  it('fails when a sensitive field is copied onto the answer', () => {
    const text = JSON.stringify(detail);
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
    }
    expect(Object.keys(detail ?? {}).sort()).toEqual(
      [
        'amount_net',
        'amount_total',
        'created_at',
        'created_day',
        'currency',
        'fee',
        'flagged',
        'id',
        'market',
        'method',
        'mycashback_amount',
        'payout_correction',
        'rejection_code',
        'status',
        'updated_at',
        'updated_day',
        'user_id',
        'withdraw_mode',
      ].sort(),
    );
  });

  it('counts a missing companion as null, not zero, and drops a non-numeric amount', () => {
    expect(adminV2WithdrawalDetail(ROW, null)?.mycashback_amount).toBeNull();
  });
});
