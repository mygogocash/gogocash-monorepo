import {
  isGoGoPassValuePreviewAboveMonthlyPrice,
  parseGoGoPassValuePreviewResponse,
  type GoGoPassValuePreview,
} from '@gogocash/contracts';

const preview: GoGoPassValuePreview = {
  currency: 'THB',
  questAwardCount: 3,
  questBonusPoints: 340,
  windowDays: 90,
  windowEndAt: '2026-09-27T12:00:00.000Z',
  windowStartAt: '2026-06-29T12:00:00.000Z',
  withdrawFeeSavingsSatang: 6000,
  withdrawFeeWaiverCount: 3,
};

describe('parseGoGoPassValuePreviewResponse', () => {
  it('accepts a well-formed preview and returns a checked copy without unknown fields', () => {
    const parsed = parseGoGoPassValuePreviewResponse({
      preview: { ...preview, futureField: 'ignored' },
      serverHint: true,
    });

    expect(parsed).toEqual({ preview });
    expect(parsed?.preview).not.toHaveProperty('futureField');
    expect(parsed).not.toHaveProperty('serverHint');
  });

  it('accepts the explicit no-card answer', () => {
    expect(parseGoGoPassValuePreviewResponse({ preview: null })).toEqual({
      preview: null,
    });
  });

  it('turns a zero-value preview into no card, so a client never renders "saved ฿0"', () => {
    expect(
      parseGoGoPassValuePreviewResponse({
        preview: {
          ...preview,
          questAwardCount: 0,
          questBonusPoints: 0,
          withdrawFeeSavingsSatang: 0,
          withdrawFeeWaiverCount: 0,
        },
      }),
    ).toEqual({ preview: null });
  });

  it.each([
    ['a bare null body', null],
    ['a missing preview key', {}],
    ['a string', 'preview'],
    [
      'fractional satang',
      { preview: { ...preview, withdrawFeeSavingsSatang: 60.5 } },
    ],
    [
      'negative satang',
      { preview: { ...preview, withdrawFeeSavingsSatang: -1 } },
    ],
    [
      'satang as a string',
      { preview: { ...preview, withdrawFeeSavingsSatang: '6000' } },
    ],
    [
      'unsafe integer satang',
      { preview: { ...preview, withdrawFeeSavingsSatang: 2 ** 53 } },
    ],
    ['fractional points', { preview: { ...preview, questBonusPoints: 1.5 } }],
    ['negative count', { preview: { ...preview, withdrawFeeWaiverCount: -1 } }],
    ['another currency', { preview: { ...preview, currency: 'USD' } }],
    ['a zero window', { preview: { ...preview, windowDays: 0 } }],
    [
      'an unparseable window start',
      { preview: { ...preview, windowStartAt: 'soon' } },
    ],
    [
      'a missing window end',
      { preview: { ...preview, windowEndAt: undefined } },
    ],
    [
      'savings without any waived withdrawal',
      { preview: { ...preview, withdrawFeeWaiverCount: 0 } },
    ],
    [
      'points without any boosted award',
      { preview: { ...preview, questAwardCount: 0 } },
    ],
  ])('rejects %s', (_label, payload) => {
    expect(parseGoGoPassValuePreviewResponse(payload)).toBeNull();
  });
});

describe('isGoGoPassValuePreviewAboveMonthlyPrice', () => {
  it('is true only when the monthly average of real fee savings reaches the store price', () => {
    // 90 days = 3 months; ฿147 over the window is exactly ฿49 a month.
    const atPrice = { ...preview, withdrawFeeSavingsSatang: 14_700 };
    const belowPrice = { ...preview, withdrawFeeSavingsSatang: 14_699 };

    expect(isGoGoPassValuePreviewAboveMonthlyPrice(atPrice, 4_900, 'THB')).toBe(
      true,
    );
    expect(
      isGoGoPassValuePreviewAboveMonthlyPrice(belowPrice, 4_900, 'THB'),
    ).toBe(false);
  });

  it('never counts Quest points toward the baht comparison', () => {
    const pointsOnly = {
      ...preview,
      questBonusPoints: 1_000_000,
      withdrawFeeSavingsSatang: 0,
      withdrawFeeWaiverCount: 0,
    };

    expect(
      isGoGoPassValuePreviewAboveMonthlyPrice(pointsOnly, 4_900, 'THB'),
    ).toBe(false);
  });

  it.each([
    ['a store price in another currency', 4_900, 'USD'],
    ['a zero price', 0, 'THB'],
    ['a negative price', -4_900, 'THB'],
    ['a fractional satang price', 4_900.5, 'THB'],
    ['a non-finite price', Number.NaN, 'THB'],
  ])('fails closed for %s', (_label, price, currency) => {
    const generous = { ...preview, withdrawFeeSavingsSatang: 1_000_000 };

    expect(
      isGoGoPassValuePreviewAboveMonthlyPrice(generous, price, currency),
    ).toBe(false);
  });
});
