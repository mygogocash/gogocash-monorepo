import { adminV2MemberSummary } from '@gogocash/contracts';

/**
 * #5708 S18 slice 3: the redaction pin. A stored member carries a name,
 * email, phone, national id, address, bank and account number. The summary
 * the agent receives keeps none of them. Money is cut to 2 decimals. The
 * join day is a Bangkok calendar day. A digit token is not a status,
 * membership or currency.
 */
const ID = '66f1c2a9e4b07d3a1c5e8f20';

const SECRETS = [
  '1234567890',
  '9876543210',
  '12345678',
  'Bangkok Bank',
  'Somchai Rakdee',
  'somchai@example.com',
  '+66812345678',
  '1103700123456',
  '99/1 Sukhumvit Road',
  'device-9f3a',
  '2026-09-01T00:00:00.000Z',
  'secret-token-value',
  'bearer-secret-token',
];

const ROW = {
  _id: ID,
  account_no: '1234567890',
  account_number: '9876543210',
  account_name: 'Somchai Rakdee',
  bank_name: 'Bangkok Bank',
  phone: '+66812345678',
  mobile: '+66812345678',
  email: 'somchai@example.com',
  username: 'Somchai Rakdee',
  national_id: '1103700123456',
  address: '99/1 Sukhumvit Road',
  legal_address: '99/1 Sukhumvit Road',
  device_id: 'device-9f3a',
  token: 'bearer-secret-token',
  idempotency_key: 'secret-token-value',
  status: '9876543210',
  membership_tier: '9876543210',
  verified_phone_e164: '+66812345678',
  deletion_scheduled_for: '2026-09-01T00:00:00.000Z',
  market: 'TH',
  createdAt: new Date('2026-07-18T16:30:00.000Z'),
  wallet_frozen: true,
  email_verified: true,
  phone_verified: '+66812345678',
  conversion_count: 4,
  withdrawal_count: 1,
  money: [
    { currency: 'THB', cashback_total: 15.759, withdrawn_total: 100.999 },
    { currency: '9876543210', cashback_total: 1.109, withdrawn_total: 0 },
    { currency: '12345678', cashback_total: 0, withdrawn_total: 0 },
  ],
};

describe('adminV2MemberSummary redacts one member (#5708)', () => {
  const summary = adminV2MemberSummary(ROW);

  it('keeps the operational fields and cuts money once to 2 decimals', () => {
    expect(summary).toEqual({
      id: ID,
      market: 'TH',
      member_since_day: '2026-07-18',
      status: 'active',
      membership: 'none',
      counts: { conversions: 4, withdrawals: 1 },
      money: [
        { currency: 'THB', cashback_total: 15.75, withdrawn_total: 100.99 },
        { currency: 'unknown', cashback_total: 1.1, withdrawn_total: 0 },
      ],
      flags: {
        wallet_frozen: true,
        deletion_scheduled: false,
        email_verified: true,
        phone_verified: false,
        linked_mycashback: false,
      },
    });
  });

  it('fails when a sensitive field or a digit token is copied onto the answer', () => {
    const text = JSON.stringify(summary);
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
    }
    expect(Object.keys(summary ?? {}).sort()).toEqual(
      [
        'counts',
        'flags',
        'id',
        'market',
        'member_since_day',
        'membership',
        'money',
        'status',
      ].sort(),
    );
  });
});
