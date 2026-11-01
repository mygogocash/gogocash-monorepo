import {
  PARTNER_TERMS_TEXT_MAX,
  isPromotionMethod,
  parsePartnerTerms,
  partnerTermsHash,
  partnerTermsPlainText,
  partnerTermsTextForRecord,
  promotionMethodLabels,
} from './programme-rules.terms';

/*
 * #3130 slice D. Text shapes modelled on the Involve offer descriptions #3118
 * reported (2 Oct 2026). They are reconstructions, not copies of live text:
 * the reading must stay conservative because the real text is not in this
 * repository.
 */
const LAZADA_STYLE = [
  'Lazada is the leading online shopping platform in Thailand.',
  'Allowed Promotion Methods:',
  'Social Media',
  'Content / Blog',
  'Prohibited Promotion Methods:',
  'Cashback',
  'Incentivised traffic / Loyalty',
  'Sub-network',
  'Extension & Software',
].join('\n');

describe('parsePartnerTerms (#3130 slice D)', () => {
  it('reads the #3118 shape: cashback and loyalty under a Prohibited heading', () => {
    expect(parsePartnerTerms(LAZADA_STYLE)).toEqual({
      parse_status: 'parsed',
      allowed_methods: ['social_media', 'content_sites'],
      prohibited_methods: [
        'cashback',
        'incentivised_loyalty',
        'sub_network',
        'browser_extension',
      ],
      cashback: 'prohibited',
    });
  });

  it('reads the same terms from HTML markup', () => {
    const html =
      '<p><b>Allowed Promotion Methods</b><br>Social Media<br>Content / Blog</p>' +
      '<p><strong>Prohibited Promotion Methods:</strong><ul><li>Cashback</li>' +
      '<li>Incentivised traffic &amp; Loyalty</li><li>Coupon &amp; Discount Codes</li></ul></p>';
    const parsed = parsePartnerTerms(html);
    expect(parsed.cashback).toBe('prohibited');
    expect(parsed.prohibited_methods).toEqual([
      'cashback',
      'incentivised_loyalty',
      'coupon_codes',
    ]);
    expect(parsed.allowed_methods).toEqual(['social_media', 'content_sites']);
  });

  it('treats a loyalty prohibition alone as prohibiting cashback (Kiwi, B2S)', () => {
    const parsed = parsePartnerTerms(
      'Prohibited traffic sources: Incentivised traffic / Loyalty',
    );
    expect(parsed.cashback).toBe('prohibited');
    expect(parsed.prohibited_methods).toEqual(['incentivised_loyalty']);
  });

  it('reads an inline prohibition', () => {
    expect(
      parsePartnerTerms('Please note: cashback sites are not allowed.')
        .cashback,
    ).toBe('prohibited');
    expect(parsePartnerTerms('No cashback or coupon sites.').cashback).toBe(
      'prohibited',
    );
  });

  it('records allowed only when cashback is named as allowed', () => {
    expect(
      parsePartnerTerms(
        'Allowed promotion methods: Cashback, Coupon & Discount Codes, Social Media',
      ),
    ).toEqual({
      parse_status: 'parsed',
      allowed_methods: ['cashback', 'coupon_codes', 'social_media'],
      prohibited_methods: [],
      cashback: 'allowed',
    });
  });

  it('never reads "Social Media only" as allowing cashback', () => {
    const parsed = parsePartnerTerms(
      'Allowed promotion methods: Social Media only',
    );
    expect(parsed.cashback).toBe('unknown');
    expect(parsed.allowed_methods).toEqual(['social_media']);
  });

  it('counts a method named both ways as prohibited', () => {
    const parsed = parsePartnerTerms(
      'Allowed: Cashback, Email\nProhibited: Cashback',
    );
    expect(parsed.cashback).toBe('prohibited');
    expect(parsed.allowed_methods).toEqual(['email']);
    expect(parsed.prohibited_methods).toEqual(['cashback']);
  });

  it('does not read "disallowed" or "not allowed" headings as allowed', () => {
    expect(parsePartnerTerms('Disallowed methods: Cashback').cashback).toBe(
      'prohibited',
    );
    expect(parsePartnerTerms('Not allowed: Cashback, Email')).toMatchObject({
      allowed_methods: [],
      prohibited_methods: ['cashback', 'email'],
    });
  });

  it('reads chat-app sharing rules (Shopee TH CPS) without guessing cashback', () => {
    const parsed = parsePartnerTerms(
      'Prohibited promotion methods: sharing links in chat apps such as LINE groups',
    );
    expect(parsed.prohibited_methods).toEqual(['chat_apps']);
    expect(parsed.cashback).toBe('unknown');
  });

  it('stops a heading list at the next labelled block', () => {
    const parsed = parsePartnerTerms(
      'Allowed promotion methods:\nSocial Media\nCommission: 5% per sale, paid as cashback to members',
    );
    expect(parsed.allowed_methods).toEqual(['social_media']);
    expect(parsed.cashback).toBe('unknown');
  });

  it('returns unknown with no methods for text with no rules', () => {
    for (const raw of [
      'Shop the latest fashion at great prices.',
      '',
      undefined,
      null,
      42,
      'Cashback allowed',
    ]) {
      const parsed = parsePartnerTerms(raw);
      if (raw === 'Cashback allowed') {
        // Named next to a clear verb: the one inline form read as allowed.
        expect(parsed.cashback).toBe('allowed');
        continue;
      }
      expect(parsed).toEqual({
        parse_status: 'unparsed',
        allowed_methods: [],
        prohibited_methods: [],
        cashback: 'unknown',
      });
    }
  });

  it('does not read a sentence ending in "allowed" as a heading', () => {
    const parsed = parsePartnerTerms(
      'Only one account per customer is allowed\nCashback and coupons apply to the app',
    );
    expect(parsed.parse_status).toBe('unparsed');
    expect(parsed.cashback).toBe('unknown');
  });
});

describe('partner terms text and hash', () => {
  it('ignores markup, case and whitespace changes', () => {
    const a = partnerTermsHash('Prohibited:  Cashback\r\n\r\nLoyalty');
    const b = partnerTermsHash('<p>prohibited: <b>CASHBACK</b></p><br>loyalty');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(partnerTermsHash('Prohibited: Cashback, Email')).not.toBe(a);
  });

  it('keeps plain lines and bounds the stored text', () => {
    expect(partnerTermsPlainText('<li>One</li><li>Two &amp; three</li>')).toBe(
      'One\nTwo & three',
    );
    expect(partnerTermsTextForRecord('x'.repeat(5000))).toHaveLength(
      PARTNER_TERMS_TEXT_MAX,
    );
  });

  it('labels and validates method keys', () => {
    expect(promotionMethodLabels(['cashback', 'sub_network'])).toBe(
      'Cashback, Sub-network',
    );
    expect(isPromotionMethod('cashback')).toBe(true);
    expect(isPromotionMethod('cash back')).toBe(false);
  });

  it('pins the stored hash of an en-dash text (#4419: dashes stay out of the hash)', () => {
    // Computed on origin/main aba8f8c27, before #4419. Dash normalisation must
    // not reach partnerTermsHash, or every synced en-dash text reads as changed.
    expect(
      partnerTermsHash(
        'Allowed promotion methods:\n- Cash' +
          String.fromCharCode(0x2013) +
          'back',
      ),
    ).toBe('c39008526e4f46807a76a1559fc1f4787655d584cac808b6635bdcdd96a7cd60');
  });
});

describe('parsePartnerTerms dash forms (#4419)', () => {
  const EN_DASH = String.fromCharCode(0x2013);

  it('reads an en dash in cash-back as a hyphen, under an allowed or a prohibited heading', () => {
    expect(
      parsePartnerTerms('Allowed promotion methods:\n- Cash' + EN_DASH + 'back')
        .cashback,
    ).toBe('allowed');
    expect(
      parsePartnerTerms(
        'Prohibited promotion methods:\n- Cash' + EN_DASH + 'back',
      ).cashback,
    ).toBe('prohibited');
  });
});
