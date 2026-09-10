import {
  REFERRAL_COPY_FIELDS,
  validateReferralProgrammeCopy,
} from './referral-programme-copy';

/**
 * The referral card's words become admin-editable, and this is what stands
 * between an operator and a promise GoGoCash cannot keep.
 *
 * Two failures are being guarded, and both are silent:
 *
 * 1. A rewrite that frames the bonus against what the friend SPENT or what the
 *    shop PAID. Against spend the bonus is `percent x the brand's own rate` — a
 *    different number at every store — so any single published figure
 *    over-promises somewhere. This is the exact wording the owner removed on
 *    2026-09-10; a free text box hands it straight back.
 * 2. A number typed as a literal instead of left as its slot. The engine fills
 *    {percent} and {limit} from what it will actually pay. Typed by hand they
 *    stop tracking the engine, and the card starts quoting a rule nobody
 *    enforces.
 */

const ok = {
  cash_tag_en: 'Always earning',
  cash_tag_th: 'ได้ตลอด',
  cash_lead_en: "of your friend's cashback, every time they shop",
  cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป',
  cash_body_en:
    'When a friend you invited earns cashback, you get {percent}% of what they earned.',
  cash_body_th:
    'เมื่อเพื่อนได้รับเงินคืน คุณจะได้ {percent}% ของยอดที่เพื่อนได้รับ',
  cash_fine_en: 'Counts on their first {limit} approved purchases.',
  cash_fine_th: 'นับเฉพาะ {limit} คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน',
};

const errorsFor = (over: Partial<typeof ok>) =>
  validateReferralProgrammeCopy({ ...ok, ...over });

describe('validateReferralProgrammeCopy > the wording that shipped', () => {
  it('accepts it', () => {
    expect(validateReferralProgrammeCopy(ok)).toEqual([]);
  });

  it('accepts an empty draft — nothing set means the built-in copy stands', () => {
    expect(validateReferralProgrammeCopy({})).toEqual([]);
  });
});

describe('validateReferralProgrammeCopy > the bonus may not be quoted against spend', () => {
  it.each([
    'of what your friend spends, every time they shop',
    'of your spending, every time they shop',
    'of the amount they pay at checkout',
    'of their order total',
  ])('rejects %j', (text) => {
    const errors = errorsFor({ cash_lead_en: text });
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe('cash_lead_en');
    expect(errors[0].reason).toMatch(/spend/i);
  });

  it('rejects the Thai form too, not only the English', () => {
    // An operator writing only the Thai field can undo the rule just as
    // completely, and nobody reviewing the English would ever see it.
    const errors = errorsFor({
      cash_lead_th: 'ของยอดที่เพื่อนจ่าย ทุกครั้งที่ช้อป',
    });
    expect(errors.map((e) => e.field)).toEqual(['cash_lead_th']);
  });
});

describe('validateReferralProgrammeCopy > nor against what the shop pays us', () => {
  it.each([
    'of what the shop pays them, every time they shop',
    'of what the brand paid us',
    'of the merchant payout',
  ])('rejects %j', (text) => {
    const errors = errorsFor({ cash_lead_en: text });
    expect(errors[0]?.reason).toMatch(/shop|brand|merchant/i);
  });

  it('rejects the Thai form too', () => {
    const errors = errorsFor({
      cash_body_th: 'คุณจะได้ {percent}% ของยอดที่ร้านค้าจ่าย',
    });
    expect(errors.map((e) => e.field)).toEqual(['cash_body_th']);
  });
});

describe('validateReferralProgrammeCopy > the numbers stay slots', () => {
  it('rejects a body that has lost its percentage slot', () => {
    const errors = errorsFor({
      cash_body_en:
        'When a friend earns cashback, you get 15% of what they earned.',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe('cash_body_en');
    expect(errors[0].reason).toContain('{percent}');
  });

  it('rejects fine print that has lost its limit slot', () => {
    const errors = errorsFor({
      cash_fine_en: 'Counts on their first 10 approved purchases.',
    });
    expect(errors[0].reason).toContain('{limit}');
  });

  it('rejects a stray digit typed beside the slot', () => {
    // "{percent}% of the first 3 orders" reads fine and pays nothing like it.
    const errors = errorsFor({
      cash_body_en: 'You get {percent}% of what they earned, on 3 orders.',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe('cash_body_en');
  });

  it('rejects a slot the engine does not fill', () => {
    const errors = errorsFor({
      cash_body_en: 'You get {percent}% of {whatever} they earned.',
    });
    expect(errors[0].reason).toMatch(/\{whatever\}/);
  });

  it('leaves the tag and the key sentence free of slots and digits', () => {
    expect(
      errorsFor({ cash_lead_en: 'of 10% of their cashback' }),
    ).toHaveLength(1);
  });
});

describe('validateReferralProgrammeCopy > a language cannot be left behind', () => {
  it('rejects English written without its Thai', () => {
    const errors = validateReferralProgrammeCopy({
      cash_lead_en: 'of the cashback your friend receives',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe('cash_lead_th');
    expect(errors[0].reason).toMatch(/Thai/i);
  });

  it('rejects Thai written without its English', () => {
    const errors = validateReferralProgrammeCopy({
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
    });
    expect(errors.map((e) => e.field)).toEqual(['cash_lead_en']);
  });

  it('treats whitespace as absent, so a space cannot pass for a translation', () => {
    const errors = validateReferralProgrammeCopy({
      cash_lead_en: 'of the cashback your friend receives',
      cash_lead_th: '   ',
    });
    expect(errors.map((e) => e.field)).toEqual(['cash_lead_th']);
  });
});

describe('validateReferralProgrammeCopy > the shape of the thing', () => {
  it('reports every bad field rather than stopping at the first', () => {
    const errors = errorsFor({
      cash_lead_en: 'of what you spend',
      cash_fine_en: 'Counts on their first 10 purchases.',
    });
    expect(errors.map((e) => e.field).sort()).toEqual([
      'cash_fine_en',
      'cash_lead_en',
    ]);
  });

  it('names every field the page can edit, so the UI cannot drift from it', () => {
    expect([...REFERRAL_COPY_FIELDS].sort()).toEqual(Object.keys(ok).sort());
  });

  it('refuses a field it does not know, rather than storing it', () => {
    const errors = validateReferralProgrammeCopy({
      cash_headline_en: 'anything',
    } as never);
    expect(errors[0]?.field).toBe('cash_headline_en');
  });
});
