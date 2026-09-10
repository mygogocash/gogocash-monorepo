import { resolveReferralProgrammeOverrides } from './referral-programme-copy';

/**
 * What the API serves the app: the operator's sentences, and nothing else.
 *
 * Deliberately NOT the whole card. The app already ships every line in three
 * languages and resolves them itself; having the API hold a second copy of the
 * same strings would give the offer two sources of truth, and the day they
 * drift a member reads one promise while a test asserts the other. So this is
 * an override layer — absent means "the app's own copy stands".
 *
 * It is also the last gate before the words reach a member. Rules tighten;
 * sentences saved under an older rule must not keep running merely because
 * they are already in the database.
 */

const stored = {
  cash_tag_en: 'Earning every day',
  cash_tag_th: 'ได้ทุกวัน',
  cash_lead_en: 'of the cashback your friend receives',
  cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
};

describe('resolveReferralProgrammeOverrides > nothing set', () => {
  it('serves no overrides at all, so the app keeps its own copy', () => {
    expect(resolveReferralProgrammeOverrides({})).toEqual({ en: {}, th: {} });
  });

  it('treats a missing record the same as an empty one', () => {
    expect(resolveReferralProgrammeOverrides(null)).toEqual({ en: {}, th: {} });
  });
});

describe('resolveReferralProgrammeOverrides > what an operator wrote', () => {
  it('serves each sentence under its own language', () => {
    const out = resolveReferralProgrammeOverrides(stored);
    expect(out.en.lead).toBe('of the cashback your friend receives');
    expect(out.th.tag).toBe('ได้ทุกวัน');
  });

  it('says nothing about the lines they did not touch', () => {
    const out = resolveReferralProgrammeOverrides(stored);
    expect(out.en.body).toBeUndefined();
    expect(out.en.fine).toBeUndefined();
  });

  it('trims, so a stray space never lands in front of a member', () => {
    const out = resolveReferralProgrammeOverrides({
      ...stored,
      cash_lead_en: '  of their cashback  ',
    });
    expect(out.en.lead).toBe('of their cashback');
  });

  it('treats a blank as untouched rather than as an empty sentence', () => {
    const out = resolveReferralProgrammeOverrides({
      ...stored,
      cash_lead_en: '   ',
      cash_lead_th: '   ',
    });
    expect(out.en.lead).toBeUndefined();
    expect(out.th.lead).toBeUndefined();
  });
});

describe('resolveReferralProgrammeOverrides > a language is never left behind', () => {
  it('drops an English sentence whose Thai went missing', () => {
    /*
     * Half a pair is the quiet failure. Served as-is, English readers get the
     * new promise and Thai readers get the app's old one — two live offers,
     * neither of them wrong on screen. Serving neither keeps one truth.
     */
    const out = resolveReferralProgrammeOverrides({
      cash_lead_en: 'of the cashback your friend receives',
    });
    expect(out).toEqual({ en: {}, th: {} });
  });

  it('drops a Thai sentence whose English went missing', () => {
    const out = resolveReferralProgrammeOverrides({
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
    });
    expect(out).toEqual({ en: {}, th: {} });
  });

  it('keeps the pairs that are whole', () => {
    const out = resolveReferralProgrammeOverrides({
      ...stored,
      cash_body_en: 'You get {percent}% of what they earned.',
    });
    expect(out.en.lead).toBe('of the cashback your friend receives');
    expect(out.en.body).toBeUndefined();
  });
});

describe('resolveReferralProgrammeOverrides > it re-checks before it serves', () => {
  it('refuses a sentence that quotes the bonus against spend', () => {
    const out = resolveReferralProgrammeOverrides({
      cash_lead_en: 'of what your friend spends',
      cash_lead_th: 'ของยอดที่เพื่อนจ่าย',
    });
    expect(out).toEqual({ en: {}, th: {} });
  });

  it('refuses a body that lost its percentage slot', () => {
    const out = resolveReferralProgrammeOverrides({
      cash_body_en: 'You earn 15% of it.',
      cash_body_th: 'คุณได้ 15% ของยอดนั้น',
    });
    expect(out.en.body).toBeUndefined();
  });

  it('drops the whole pair when only one half went bad', () => {
    // English fails, Thai is fine. Serving the Thai alone would leave English
    // readers on the app's copy and Thai readers on the operator's — the same
    // split as a missing translation, arrived at from the other direction.
    const out = resolveReferralProgrammeOverrides({
      cash_lead_en: 'of what your friend spends',
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
    });
    expect(out).toEqual({ en: {}, th: {} });
  });

  it('keeps the good sentences when a different line is bad', () => {
    const out = resolveReferralProgrammeOverrides({
      ...stored,
      cash_body_en: 'You earn 15% of it.',
      cash_body_th: 'คุณได้ 15% ของยอดนั้น',
    });
    expect(out.en.lead).toBe('of the cashback your friend receives');
    expect(out.en.body).toBeUndefined();
  });

  it('ignores a field that is not part of the card', () => {
    const out = resolveReferralProgrammeOverrides({
      cash_headline_en: 'anything at all',
    } as never);
    expect(out).toEqual({ en: {}, th: {} });
  });
});
