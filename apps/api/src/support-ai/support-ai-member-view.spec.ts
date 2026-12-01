import {
  AI_ORDER_ROW_LIMIT,
  aiClaimRows,
  aiOrderRows,
  aiWithdrawalRows,
  bangkokDay,
  cutMoney,
  lastFour,
} from './support-ai-member-view';

describe('support AI member view', () => {
  describe('lastFour', () => {
    it('keeps only the last 4 characters, ignoring spaces and dashes', () => {
      expect(lastFour('123-456 7890')).toBe('***7890');
      expect(lastFour('2601ABCDEF8841')).toBe('***8841');
      expect(lastFour(250118123456)).toBe('***3456');
    });

    it('hides a short id completely and gives null for nothing', () => {
      expect(lastFour('1234')).toBe('***');
      expect(lastFour('  ')).toBeNull();
      expect(lastFour(undefined)).toBeNull();
      expect(lastFour({})).toBeNull();
    });
  });

  describe('cutMoney', () => {
    it('cuts to 2 decimals and never rounds', () => {
      expect(cutMoney(24.958)).toBe('24.95');
      expect(cutMoney(19.99)).toBe('19.99');
      expect(cutMoney('97.87000000000012')).toBe('97.87');
      expect(cutMoney(0.03)).toBe('0.03');
    });

    it('gives null for anything that is not a finite number', () => {
      expect(cutMoney(null)).toBeNull();
      expect(cutMoney('abc')).toBeNull();
      expect(cutMoney(Number.NaN)).toBeNull();
    });
  });

  describe('bangkokDay', () => {
    it('reads the Bangkok calendar day (UTC+7)', () => {
      expect(bangkokDay(new Date('2026-11-30T16:59:59.999Z'))).toBe(
        '2026-11-30',
      );
      expect(bangkokDay('2026-11-30T17:00:00.000Z')).toBe('2026-12-01');
      expect(bangkokDay('not a date')).toBeNull();
      expect(bangkokDay(undefined)).toBeNull();
    });
  });

  describe('aiOrderRows', () => {
    const shopee = {
      offer_name: 'Shopee',
      datetime_conversion: '2026-09-28T03:00:00.000Z',
      currency: 'THB',
      sale_amount: 890,
      payoutNew: 2.675,
      payout: 26.7,
      conversion_status: 'pending',
      adv_sub1: '2509280ABC8841',
      aff_sub1: 'user_id:68bf99fed9667685c1637607',
      user_id: '68bf99fed9667685c1637607',
      raw: { email: 'someone@example.com' },
    };
    const lazada = {
      offer_name: 'Lazada',
      datetime_conversion: '2026-11-20T05:00:00.000Z',
      currency: 'THB',
      sale_amount: '1250',
      payoutNew: '3.75',
      conversion_status: 'rejected',
      rejection_reason_type: 'not_match_advertiser_report',
      conversion_id: 991122334,
    };

    it('keeps only the allowlisted fields, newest purchase first', () => {
      const rows = aiOrderRows([shopee, lazada]);
      expect(rows).toEqual([
        {
          shop: 'Lazada',
          purchase_day: '2026-11-20',
          currency: 'THB',
          order_value: '1250.00',
          member_cashback: '3.75',
          status: 'rejected',
          rejection_reason_type: 'not_match_advertiser_report',
          order_id: '***2334',
        },
        {
          shop: 'Shopee',
          purchase_day: '2026-09-28',
          currency: 'THB',
          order_value: '890.00',
          member_cashback: '2.67',
          status: 'pending',
          rejection_reason_type: null,
          order_id: '***8841',
        },
      ]);
    });

    it('never carries the partner payout, the member id or the raw postback', () => {
      const json = JSON.stringify(aiOrderRows([shopee]));
      expect(json).not.toContain('26.7');
      expect(json).not.toContain('68bf99fed9667685c1637607');
      expect(json).not.toContain('someone@example.com');
    });

    it('filters by shop as the customer writes it, status and Bangkok days', () => {
      expect(
        aiOrderRows([shopee, lazada], { shop: 'shopee' }).map((r) => r.shop),
      ).toEqual(['Shopee']);
      expect(
        aiOrderRows([shopee, lazada], { status: 'rejected' }).map(
          (r) => r.shop,
        ),
      ).toEqual(['Lazada']);
      expect(
        aiOrderRows([shopee, lazada], {
          purchasedFrom: '2026-10-01',
          purchasedTo: '2026-11-30',
        }).map((r) => r.shop),
      ).toEqual(['Lazada']);
    });

    it('answers at most the row limit and ignores rows that are not objects', () => {
      const many = Array.from({ length: AI_ORDER_ROW_LIMIT + 5 }, () => shopee);
      expect(aiOrderRows([...many, null, 'x', 3])).toHaveLength(
        AI_ORDER_ROW_LIMIT,
      );
      expect(aiOrderRows(undefined)).toEqual([]);
    });

    it('gives a status only in the member words pending, approved or rejected', () => {
      expect(
        aiOrderRows([{ ...shopee, conversion_status: 'held_for_review' }])[0]
          .status,
      ).toBeNull();
    });
  });

  describe('aiClaimRows', () => {
    it('maps stored statuses to the member words and drops personal data', () => {
      const rows = aiClaimRows([
        {
          status: 'investigating',
          offer_snapshot: { name: 'Lazada', source: 'involve' },
          customer_snapshot: {
            name: 'Somchai',
            email: 'somchai@example.com',
            phone: '0812345678',
          },
          order_id: '880011223344',
          purchase_date: '2026-11-20T05:00:00.000Z',
          createdAt: '2026-11-26T02:00:00.000Z',
          order_amount: 1250,
          currency: 'THB',
          remarks: 'please call me',
          notes: [{ text: 'staff note' }],
        },
        { status: 'approved', resolved_at: '2026-11-28T10:00:00.000Z' },
        { status: 'something-new' },
      ]);
      expect(rows[0]).toEqual({
        shop: 'Lazada',
        purchase_day: '2026-11-20',
        submitted_day: '2026-11-26',
        currency: 'THB',
        order_value: '1250.00',
        status: 'in_review',
        resolved_day: null,
        order_id: '***3344',
      });
      expect(rows[1].status).toBe('confirmed');
      expect(rows[1].resolved_day).toBe('2026-11-28');
      expect(rows[2].status).toBe('submitted');
      const json = JSON.stringify(rows);
      for (const secret of [
        'Somchai',
        'somchai@example.com',
        '0812345678',
        'please call me',
        'staff note',
      ]) {
        expect(json).not.toContain(secret);
      }
    });
  });

  describe('aiWithdrawalRows', () => {
    it('shows the account as its last 4 digits and never the account name', () => {
      const rows = aiWithdrawalRows([
        {
          _id: '6750aa',
          status: 'processing',
          method: 'bank',
          currency: 'THB',
          amount_total: 245,
          amount_net: 225,
          bank_name: 'Kasikornbank',
          account_number: '123-4-55193',
          account_name: 'Somchai K.',
          payout_correction_note: 'fix the name',
          createdAt: '2026-11-30T07:10:00.000Z',
        },
      ]);
      expect(rows).toEqual([
        {
          requested_day: '2026-11-30',
          currency: 'THB',
          amount_total: '245.00',
          amount_net: '225.00',
          method: 'bank',
          bank: 'Kasikornbank',
          account: '***5193',
          status: 'processing',
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain('Somchai');
      expect(JSON.stringify(rows)).not.toContain('123-4-55193');
    });
  });
});
