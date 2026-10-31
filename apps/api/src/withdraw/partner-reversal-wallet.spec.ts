import {
  memberPartnerReversalLines,
  partnerReversalStillOwedThb,
} from './partner-reversal-wallet';

/**
 * A take-back line as `applyPartnerReversal` writes it
 * (partner-reversal-line.ts: the partner_reversal subdocument and the row).
 */
function takeBack(
  over: Record<string, unknown> = {},
  line: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: '6720f0f0f0f0f0f0f0f0f0a1',
    type: 'debit',
    amount: 50,
    currency: 'THB',
    reason: 'Lazada notice: Order was cancelled or returned',
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: 'partner-reversal:6720f0f0f0f0f0f0f0f0f0b2:1:take_back',
    idempotency_effect_hash: 'a'.repeat(64),
    createdAt: new Date('2026-10-29T03:00:00.000Z'),
    partner_reversal: {
      kind: 'take_back',
      conversion_object_id: '6720f0f0f0f0f0f0f0f0f0b2',
      conversion_id: '9100',
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      reason_type: 'cancelled_or_returned',
      brand: 'Lazada',
      ...line,
    },
    ...over,
  };
}

function restoreLine(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return takeBack(
    {
      _id: '6720f0f0f0f0f0f0f0f0f0a2',
      type: 'credit',
      reason: 'Lazada notice: confirmed again',
      createdAt: new Date('2026-10-30T03:00:00.000Z'),
      ...over,
    },
    { kind: 'restore', reason_type: undefined, partner_status: 'approved' },
  );
}

const ADMIN_DEBIT = {
  _id: 'x1',
  type: 'debit',
  amount: 6.36,
  currency: 'THB',
  reason: 'Manual fix',
  admin_id: 'admin-1',
  admin_name: 'Ops',
};
const ADMIN_CREDIT = {
  _id: 'x2',
  type: 'credit',
  amount: 15,
  currency: 'THB',
  reason: 'Giveaway',
  reward_kind: 'giveaway',
  admin_id: 'admin-1',
  admin_name: 'Ops',
};

describe('#3107 D3-B member display: partner-reversal-wallet', () => {
  describe('memberPartnerReversalLines', () => {
    it('given a take-back line > then one row with its kind, amount, currency, brand, reason type, order id and written time', () => {
      expect(memberPartnerReversalLines([takeBack()])).toEqual([
        {
          _id: '6720f0f0f0f0f0f0f0f0f0a1',
          kind: 'take_back',
          amount: 50,
          currency: 'THB',
          brand: 'Lazada',
          reason_type: 'cancelled_or_returned',
          conversion_id: '9100',
          createdAt: '2026-10-29T03:00:00.000Z',
        },
      ]);
    });

    it('given a restore line > then a restore row with no reason type', () => {
      const rows = memberPartnerReversalLines([restoreLine()]);
      expect(rows).toEqual([
        {
          _id: '6720f0f0f0f0f0f0f0f0f0a2',
          kind: 'restore',
          amount: 50,
          currency: 'THB',
          brand: 'Lazada',
          conversion_id: '9100',
          createdAt: '2026-10-30T03:00:00.000Z',
        },
      ]);
      expect(Object.keys(rows[0])).not.toContain('reason_type');
    });

    // pin: passes on the stub; pins mutant MA0 (admin rows must never read as lines).
    it('given admin debits and credits only > then no row', () => {
      expect(memberPartnerReversalLines([ADMIN_DEBIT, ADMIN_CREDIT])).toEqual(
        [],
      );
    });

    it('given a take-back written as a credit or a restore written as a debit > then no row', () => {
      expect(
        memberPartnerReversalLines([
          takeBack({ type: 'credit' }),
          restoreLine({ type: 'debit' }),
        ]),
      ).toEqual([]);
      expect(memberPartnerReversalLines([takeBack()])).toHaveLength(1);
    });

    it('given an amount of 0, below 0, NaN or a string > then no row', () => {
      expect(
        memberPartnerReversalLines([
          takeBack({ amount: 0 }),
          takeBack({ amount: -5 }),
          takeBack({ amount: Number.NaN }),
          takeBack({ amount: '50' }),
        ]),
      ).toEqual([]);
      expect(
        memberPartnerReversalLines([takeBack({ amount: 0.01 })]),
      ).toHaveLength(1);
    });

    it('given a currency other than THB or USD > then no row, and a missing currency reads as USD', () => {
      expect(
        memberPartnerReversalLines([takeBack({ currency: 'VND' })]),
      ).toEqual([]);
      expect(
        memberPartnerReversalLines([takeBack({ currency: undefined })]),
      ).toEqual([expect.objectContaining({ currency: 'USD' })]);
      expect(
        memberPartnerReversalLines([takeBack({ currency: ' thb ' })]),
      ).toEqual([expect.objectContaining({ currency: 'THB' })]);
    });

    it('given a take-back with an unknown or missing reason type, or a blank brand > then no reason type and the brand reads Partner', () => {
      const rows = memberPartnerReversalLines([
        takeBack({}, { reason_type: 'made_up', brand: '  ' }),
      ]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(expect.objectContaining({ brand: 'Partner' }));
      expect(Object.keys(rows[0])).not.toContain('reason_type');
    });

    it('then no row carries the stored English reason, admin id or name, idempotency key, effect hash, episode, partner word or source', () => {
      const rows = memberPartnerReversalLines([takeBack(), restoreLine()]);
      const json = JSON.stringify(rows);
      expect(json).not.toContain('notice:');
      expect(json).not.toContain('system:partner-reversal');
      expect(json).not.toContain('Partner notice (automatic)');
      expect(json).not.toContain('idempotency');
      expect(json).not.toContain('aaaa');
      expect(json).not.toContain('episode');
      expect(json).not.toContain('rejected');
      expect(json).not.toContain('involve');
      expect(rows).toHaveLength(2);
    });

    it('given an unreadable written time > then createdAt is null', () => {
      expect(
        memberPartnerReversalLines([takeBack({ createdAt: 'not a date' })]),
      ).toEqual([expect.objectContaining({ createdAt: null })]);
    });
  });

  describe('partnerReversalStillOwedThb', () => {
    it('given a 50 take-back and a balance of -30 > then 30', () => {
      expect(partnerReversalStillOwedThb(-30, [takeBack()], [-50])).toBe(30);
    });

    it('given a balance below 0 by more than the open take-backs > then only the take-back is owed', () => {
      expect(
        partnerReversalStillOwedThb(-80, [takeBack(), ADMIN_DEBIT], [-50, -30]),
      ).toBe(50);
    });

    it('given a balance of 0 or above > then 0', () => {
      expect(partnerReversalStillOwedThb(0, [takeBack()], [-50])).toBe(0);
      expect(partnerReversalStillOwedThb(10, [takeBack()], [-50])).toBe(0);
      expect(partnerReversalStillOwedThb(-30, [takeBack()], [-50])).toBe(30);
    });

    it('given a take-back and its restore > then 0 whatever the balance', () => {
      expect(
        partnerReversalStillOwedThb(
          -30,
          [takeBack(), restoreLine()],
          [-50, 50],
        ),
      ).toBe(0);
      expect(
        partnerReversalStillOwedThb(
          -30,
          [takeBack(), restoreLine(), takeBack({ _id: 'a3' })],
          [-50, 50, -50],
        ),
      ).toBe(30);
    });

    it('given a negative balance and only admin debits, or only a restore > then 0', () => {
      expect(partnerReversalStillOwedThb(-30, [ADMIN_DEBIT], [-30])).toBe(0);
      expect(partnerReversalStillOwedThb(-30, [restoreLine()], [50])).toBe(0);
      expect(partnerReversalStillOwedThb(-30, [takeBack()], [-50])).toBe(30);
    });

    it('then the owed amount is cut to 2 decimals, never rounded', () => {
      expect(partnerReversalStillOwedThb(-30.009, [takeBack()], [-50])).toBe(
        30,
      );
      expect(partnerReversalStillOwedThb(-0.004, [takeBack()], [-50])).toBe(0);
      expect(
        partnerReversalStillOwedThb(
          -93.64000000000001,
          [takeBack({ amount: 400 })],
          [-400],
        ),
      ).toBe(93.64);
    });

    it('given a USD take-back > then its THB figure from the aligned amounts is used', () => {
      expect(
        partnerReversalStillOwedThb(
          -100,
          [takeBack({ currency: 'USD', amount: 2 })],
          [-66.2],
        ),
      ).toBe(66.2);
    });

    it('given a balance that is not a number > then 0', () => {
      expect(partnerReversalStillOwedThb(Number.NaN, [takeBack()], [-50])).toBe(
        0,
      );
      expect(partnerReversalStillOwedThb(-1, [takeBack()], [-50])).toBe(1);
    });
  });
});

/** 18B (#4812) slice 3: an inviter's bonus line is marked, so the app words it as the bonus. */
describe('18B (#4812): an inviter referral bonus line', () => {
  const bonusLine = takeBack(
    {
      reason: "Referral bonus taken back: the friend's order 701 was rejected",
      admin_id: 'system:referral-bonus-reversal',
      idempotency_key:
        'referral-bonus-reversal:64b0000000000000000018a1:1:take_back',
    },
    {
      subject: 'referral_bonus',
      bonus_conversion_object_id: '64b0000000000000000018a1',
      conversion_id: '701',
      reason_type: undefined,
      brand: 'Referral bonus',
    },
  );

  it('is listed as a take-back row marked referral_bonus, labelled Referral bonus, with no reason type', () => {
    expect(memberPartnerReversalLines([bonusLine])).toEqual([
      {
        _id: '6720f0f0f0f0f0f0f0f0f0a1',
        kind: 'take_back',
        amount: 50,
        currency: 'THB',
        brand: 'Referral bonus',
        subject: 'referral_bonus',
        conversion_id: '701',
        createdAt: '2026-10-29T03:00:00.000Z',
      },
    ]);
  });

  it('given a bonus line that stored a shop name and a reason type > then neither reaches the member', () => {
    const [row] = memberPartnerReversalLines([
      takeBack(
        {},
        {
          subject: 'referral_bonus',
          conversion_id: '701',
          brand: 'Lazada',
          reason_type: 'cancelled_or_returned',
        },
      ),
    ]);
    expect(row).toMatchObject({
      brand: 'Referral bonus',
      subject: 'referral_bonus',
    });
    expect(row).not.toHaveProperty('reason_type');
  });

  it('given a bonus given back > then a restore row marked referral_bonus', () => {
    const [row] = memberPartnerReversalLines([
      takeBack(
        { _id: '6720f0f0f0f0f0f0f0f0f0a3', type: 'credit' },
        {
          kind: 'restore',
          subject: 'referral_bonus',
          conversion_id: '701',
          reason_type: undefined,
          brand: 'Referral bonus',
        },
      ),
    ]);
    expect(row).toMatchObject({
      kind: 'restore',
      brand: 'Referral bonus',
      subject: 'referral_bonus',
      conversion_id: '701',
    });
  });

  it('given a partner line > then it carries no subject', () => {
    expect(memberPartnerReversalLines([takeBack()])[0]).not.toHaveProperty(
      'subject',
    );
  });

  it('counts toward the amount still owed', () => {
    expect(partnerReversalStillOwedThb(-20, [bonusLine], [-50])).toBe(20);
  });
});
