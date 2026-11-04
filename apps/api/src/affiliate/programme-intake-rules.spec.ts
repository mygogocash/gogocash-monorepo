import type { ManagedAffiliateSyncUpdate } from './affiliate-commercial-sync';
import {
  accesstradeProgrammeIntake,
  involveProgrammeIntake,
  involveTermsAllowCashback,
  withIntakeAnswer,
} from './programme-intake-rules';

/**
 * #3884: which NEW partner programmes a sync brings in. Every case passes its
 * own env object; process.env is never touched.
 */

const ON: NodeJS.ProcessEnv = { PROGRAMME_INTAKE_RULES_ENABLED: '1' };
const ALLOWED = 'Allowed Promotion Methods: Cashback, Social Media';
const PROHIBITED = 'Prohibited Promotion Methods: Cashback';
const UNREADABLE = 'Earn on every order.';

describe('programme intake rules (#3884)', () => {
  describe('switch off', () => {
    const OFF: Array<[string, NodeJS.ProcessEnv]> = [
      ['unset', {}],
      ['0', { PROGRAMME_INTAKE_RULES_ENABLED: '0' }],
      ['true', { PROGRAMME_INTAKE_RULES_ENABLED: 'true' }],
      ['padded 1', { PROGRAMME_INTAKE_RULES_ENABLED: ' 1 ' }],
    ];

    it.each(OFF)(
      'Involve: %s brings every programme in unanswered',
      (_name, env) => {
        for (const description of [ALLOWED, PROHIBITED, UNREADABLE]) {
          expect(involveProgrammeIntake({ description }, env)).toEqual({
            insert: true,
            cashbackAllowed: null,
          });
        }
      },
    );

    it.each(OFF)(
      'AccessTrade: %s brings both lists in unanswered',
      (_name, env) => {
        expect(accesstradeProgrammeIntake(true, env)).toEqual({
          insert: true,
          cashbackAllowed: null,
        });
        expect(accesstradeProgrammeIntake(false, env)).toEqual({
          insert: true,
          cashbackAllowed: null,
        });
      },
    );
  });

  describe('switch on', () => {
    it('Involve: terms that allow cashback are born answered Yes', () => {
      expect(involveProgrammeIntake({ description: ALLOWED }, ON)).toEqual({
        insert: true,
        cashbackAllowed: true,
      });
    });

    it('Involve: terms that prohibit cashback are born answered No', () => {
      expect(involveProgrammeIntake({ description: PROHIBITED }, ON)).toEqual({
        insert: true,
        cashbackAllowed: false,
      });
    });

    it('Involve: unreadable, empty, missing or social-only terms are not brought in', () => {
      const unanswered: Array<Record<string, unknown>> = [
        { description: UNREADABLE },
        { description: '' },
        {},
        { description: 'Allowed Promotion Methods: Social Media' },
      ];
      for (const row of unanswered) {
        expect(involveProgrammeIntake(row, ON)).toEqual({ insert: false });
      }
    });

    it('Involve: a method named both ways counts as prohibited', () => {
      expect(
        involveProgrammeIntake(
          {
            description:
              'Allowed Promotion Methods: Cashback\nProhibited Promotion Methods: Cashback',
          },
          ON,
        ),
      ).toEqual({ insert: true, cashbackAllowed: false });
    });

    it('Involve: "not permitted" on a cashback item reads as prohibited, born No', () => {
      expect(
        involveProgrammeIntake(
          {
            description:
              'Allowed methods:\n- Cashback (not permitted for app installs)',
          },
          ON,
        ),
      ).toEqual({ insert: true, cashbackAllowed: false });
    });

    it('Involve: "is not allowed" on a cashback line reads as prohibited, born No', () => {
      expect(
        involveProgrammeIntake(
          {
            description:
              'Allowed: Cashback without prior approval is not allowed',
          },
          ON,
        ),
      ).toEqual({ insert: true, cashbackAllowed: false });
    });

    describe('a clean cashback shape stays Yes (review 4398 delta)', () => {
      const CLEAN: string[] = [
        'Allowed promotion methods:\n- Cashback\n- Coupons',
        'Allowed traffic sources: Cashback, Coupons, Social media',
        'Permitted methods:\n- Cashback sites\n- Email',
        'Accepted promotion types: Cashback / Loyalty',
        'Allowed:\n1. Cashback\n2. Coupon sites',
        '<p>Allowed:</p><ul><li>Cashback</li><li>Coupons</li></ul>',
        'Allowed: Cashback & Loyalty sites, Deal sites, Social media',
        'Allowed:\n- Cash-back\n- Coupons',
        'Allowed:\n- Cash back\n- Coupons',
        'Allowed:\n• Cashback\n· Coupons',
        'Allowed:\n1) Cashback\n2) Coupons',
        'Allowed: Cashback + Coupons and Deals or Social media',
        'Allowed promotion methods: Cashback, Coupon & Discount Codes, Social Media',
        '<p><b>Allowed Promotion Methods</b><br>Cashback<br>Content / Blog</p>',
        'Allowed promotion methods\n- Cashback\n- Coupons',
        'Allowed promotion methods:\n- Native ads, Search ads, Push, SMS, Newsletters\n- Discount codes\n- Cashback',
      ];

      it.each(CLEAN)('Involve: %j is born answered Yes', (description) => {
        expect(involveProgrammeIntake({ description }, ON)).toEqual({
          insert: true,
          cashbackAllowed: true,
        });
      });
    });

    describe('a cashback Yes must read clean (review 4398)', () => {
      const UNCLEAN: string[] = [
        'Allowed traffic: Cashback\nAny cashback activity will result in commission reversal',
        'Allowed: Cashback websites are banned',
        'Promotion methods: All methods except Cashback',
        "Cashback isn't allowed",
        'Cashback isn’t allowed',
        'Allowed methods:\n- Cashback\n- Avoid cashback sites',
        "Allowed: Cashback won't be accepted",
        'Allowed traffic: Avoid cashback sites',
        'Allowed: Cashback, only for coupon sites',
        'Allowed: Cashback with prior approval',
        'Allowed Promotion Methods: Social Media\nCashback websites are blocked',
        'Allowed Promotion Methods: Social Media\nCashback websites are blacklisted',
        'Allowed Promotion Methods: Social Media\nCashback traffic is ineligible',
        'Allowed Promotion Methods: Social Media\nCashback sites are unauthorized',
        'Allowed Promotion Methods: Social Media\nCashback traffic will be declined',
        'Allowed Promotion Methods: Social Media\nCashback sites strictly disallow',
        'Allowed Promotion Methods: Social Media\nCashback leads to account suspension',
        'Cashback isnt allowed',
        'Cashback sites cant be accepted',
        'Cashback isn´t allowed',
        'Cashback isnʼt allowed',
        'Cashback isn`t allowed',
        'Cashback: previously allowed',
        'Allowed:\n- Cashback (ไม่อนุญาต)',
        'Allowed:\n- Cashback (không được phép)',
        'Allowed:\n- Cashback (tidak diizinkan)',
        'Allowed promotion methods:\n- Cashback*\n* Not applicable to this campaign',
        'Cashback/Loyalty: Allowed with restrictions',
        'Cashback/Loyalty: Allowed with conditions',
        'Allowed with restrictions:\n- Cashback',
        'Allowed promotion methods:\n- Cashback, if approved by the advertiser',
        'Allowed promotion methods:\n- Cashback on request',
        'Allowed promotion methods:\n- Cashback on a case by case basis',
        'Allowed promotion methods:\n- Cashback (T&Cs apply)',
        'Allowed promotion methods:\n- Cashback (limited)',
        'Allowed promotion methods:\n- Cashback until 31 Dec 2025',
        'Allowed promotion methods:\n- Cashback (pending AM confirmation)',
        'Allowed promotion methods:\n- Cashback websites are blocked',
        'Allowed promotion methods:\n- Cashback websites are blacklisted',
        'Allowed promotion methods:\n- Cashback traffic is ineligible',
        'Allowed promotion methods:\n- Cashback sites are unauthorized',
        'Allowed promotion methods:\n- Cashback traffic will be declined',
        'Allowed promotion methods:\n- Cashback sites strictly disallow',
        'Allowed promotion methods:\n- Cashback leads to account suspension',
        'Allowed:\n- Cashback isnt allowed',
        'Allowed:\nBy joining the programme you agree to the partner terms, including the rules on how links may be shared:\n- Cashback',
        'Allowed:\nNot allowed for apps or any campaign that pays on sign-ups only:\n- Cashback',
        'Was allowed:\n- Cashback',
        'Used to be allowed:\n- Cashback',
        'Allowed:\n- Cashback?',
        'Allowed:\n- Cashback!',
        'Allowed promotion methods:\n\n- Cashback',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nNot Allowed\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\nThe following methods are not allowed\n- Cashback',
        'Allowed Promotion Methods:\n- Social Media\n- Content\n- Not Allowed\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nNOT ALLOWED\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nRestricted\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nForbidden\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nBanned\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nUnacceptable\n- Cashback\n- Coupon',
        'Allowed Promotion Methods:\n- Social Media\n- Content\nThese are not accepted\n- Cashback\n- Coupon',
        '<p><b>Allowed Promotion Methods:</b></p><ul><li>Social Media</li></ul><p><b>Not Allowed</b></p><ul><li>Cashback</li></ul>',
        '<p><b>Allowed Promotion Methods:</b></p><ul><li>Social Media</li></ul><p><b>Strictly prohibited</b></p><ul><li>Cashback</li></ul>',
        'Allowed promotion methods:\n- Cashback&lt;span title=aaaa.not allowed&gt;',
        'Allowed with advertiser consent:\n- Cashback',
        'Allowed with advertiser consent: Cashback',
        'Allowed for existing advertisers:\n- Cashback',
        'Allowed depending on country:\n- Cashback',
        'Allowed Promotion Methods (with approval):\n- Cashback',
      ];

      it.each(UNCLEAN)('Involve: %j is not brought in', (description) => {
        expect(involveProgrammeIntake({ description }, ON)).toEqual({
          insert: false,
        });
      });

      it('Involve: a clean cashback list item is still born answered Yes', () => {
        expect(
          involveProgrammeIntake(
            {
              description: 'Allowed promotion methods:\n- Cashback\n- Coupons',
            },
            ON,
          ),
        ).toEqual({ insert: true, cashbackAllowed: true });
      });
    });

    describe('review 4419: shapes that must not read as a clean Yes', () => {
      const UNCLEAN_4419: string[] = [
        'Allowed promotion methods:\n- <s>Cashback</s>\n- Coupons',
        '<p>Allowed:</p><ul><li><del>Cashback</del></li><li>Coupons</li></ul>',
        'Allowed: <strike>Cashback</strike>, Coupons',
        'Allowed:\n- <span style="text-decoration: line-through">Cashback</span>\n- Coupons',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nAll of the above are prohibited for this campaign',
        'Allowed: Cashback, Coupons\nAll of the above are subject to approval',
        'Allowed with advertiser consent, allowed methods:\n- Cashback',
        'Allowed with advertiser consent, allowed methods: Cashback, Coupons',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nProhibited: all of the above',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nNot allowed',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nNot allowed\n\n- Email',
        'Allowed promotion methods\n- Cashback\n- Coupons\nAll of the above are prohibited for this campaign',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nAll of the above are pro' +
          String.fromCharCode(0x00ad) +
          'hibited',
        'Allowed promotion methods: Cashback\nAllowed traffic sources: Social media\nAll of the above are prohibited',
        'Allowed promotion methods:\n- Cashback\n- Coupons\nAll of the above are prohibited\nContact your account manager for details',
        'Allowed: Cashback, Coupons\nProhibited unless approved in writing\nContact us for details',
        'Allowed:\n- <s class="old">Cashback</s>\n- Coupons',
        'Allowed:\n- <S>Cashback</S>\n- Coupons',
        'Allowed promotion methods: Cashback, Coupons\nProhibited: all of the above',
        'Allowed promotion methods: Cashback, Coupons\nNot allowed: any of the above without approval',
        'Allowed promotion methods: Cashback, Coupons\nProhibited: anything not listed above',
        'Allowed promotion methods: Cashback, Coupons\nProhibited: the methods mentioned',
        'Allowed promotion methods: Cashback, Coupons\nNot allowed: these methods for brand keywords',
      ];

      it.each(UNCLEAN_4419)('Involve: %j is not brought in', (description) => {
        expect(involveProgrammeIntake({ description }, ON)).toEqual({
          insert: false,
        });
      });
    });

    describe('review 4419: realistic positives born Yes', () => {
      const CLEAN_4419: string[] = [
        'Allowed:\n- Cash' + String.fromCharCode(0x2013) + 'back\n- Coupons',
        'Allowed:\n- Cash' + String.fromCharCode(0x2011) + 'back\n- Coupons',
        'Allowed:\n- Cash' + String.fromCharCode(0x00ad) + 'back\n- Coupons',
        'Allowed promotion methods:\n- Sub-network\n- Cashback',
        'Allowed promotion methods:\n- Incentivised traffic / Loyalty\n- Cashback',
        'Allowed promotion methods:\n- Extension & Software\n- Cashback',
        'Allowed promotion methods:\n- Push notifications\n- Search engine marketing\n- Promo codes\n- Cashback',
        'Allowed promotion methods' +
          String.fromCharCode(0xff1a) +
          '\n- Cashback\n- Coupons',
        'Allowed promotion methods:\n- <span class="x">Cashback</span>\n- <strong>Coupons</strong>',
        'Allowed Promotion Methods: Cashback, Coupons\nProhibited Promotion Methods: Email',
        '<p><b>Allowed Promotion Methods</b><br>Cashback<br>Coupons</p><p><b>Prohibited Promotion Methods</b><br>Sub-network</p>',
        'Allowed Promotion Methods:\n- Cashback\n- Coupons\nNot Allowed\n- Social Media',
        'Allowed: Cashback\nNot allowed: Email',
        'Allowed promotion methods:\n- Incentivized subnetwork\n- Cashback',
        'Allowed promotion methods:\n- Extensions\n- Search engines\n- Promos\n- Push notification\n- Cashback',
        'Allowed: Cashback, Coupons\n\nCommission is paid only on validated orders',
        'Allowed promotion methods:\n- Cashback\nProhibited promotion methods:\nAny method that is not listed above',
        'Allowed promotion methods: Cashback\nAllowed traffic sources: Social media',
        'Allowed promotion methods:\n- Cashback\nRestricted\n- Email',
        'Allowed promotion methods: Cashback, Coupons\nProhibited promotion methods: sharing links in chat apps such as LINE groups',
        '<p>Allowed promotion methods: Cashback, Coupons</p><p>Prohibited promotion methods: sharing links in chat apps such as LINE groups</p>',
        'Allowed Promotion Methods: Cashback, Coupons\nProhibited Promotion Methods: Brand bidding',
      ];

      it.each(CLEAN_4419)('Involve: %j is born answered Yes', (description) => {
        expect(involveProgrammeIntake({ description }, ON)).toEqual({
          insert: true,
          cashbackAllowed: true,
        });
      });
    });

    it('AccessTrade: an affiliated campaign is brought in unanswered', () => {
      expect(accesstradeProgrammeIntake(true, ON)).toEqual({
        insert: true,
        cashbackAllowed: null,
      });
    });

    it('AccessTrade: an unaffiliated-only campaign is not brought in', () => {
      expect(accesstradeProgrammeIntake(false, ON)).toEqual({ insert: false });
    });
  });

  describe('withIntakeAnswer', () => {
    const update: ManagedAffiliateSyncUpdate = {
      $set: { source: 'involve', partner_last_sync_state: 'succeeded' },
      $setOnInsert: {
        offer_id: 1,
        status: 'pending_review',
        disabled: true,
        cashback_allowed: null,
      },
    };

    it('lands a Yes or No answer in $setOnInsert and never in $set', () => {
      for (const cashbackAllowed of [true, false]) {
        const out = withIntakeAnswer(update, { insert: true, cashbackAllowed });
        expect(out.$setOnInsert).toMatchObject({
          cashback_allowed: cashbackAllowed,
          status: 'pending_review',
          disabled: true,
        });
        expect(out.$set).not.toHaveProperty('cashback_allowed');
      }
    });

    it('returns the update unchanged for a null answer or a skipped insert', () => {
      expect(
        withIntakeAnswer(update, { insert: true, cashbackAllowed: null }),
      ).toBe(update);
      expect(withIntakeAnswer(update, { insert: false })).toBe(update);
    });
  });
});

/**
 * #3884 slice 2: the clean Yes an auto-live check reads on the partner's current
 * terms. It must agree with the intake's own answer for every text.
 */
describe('involveTermsAllowCashback (#3884 slice 2)', () => {
  it('is true for the clean shapes the intake brings in as a Yes', () => {
    expect(involveTermsAllowCashback(ALLOWED)).toBe(true);
    expect(
      involveTermsAllowCashback(
        'Allowed promotion methods:\n- Cashback\n- Coupons',
      ),
    ).toBe(true);
  });

  it('is false for every text that is not a clean Yes', () => {
    for (const description of [
      PROHIBITED,
      UNREADABLE,
      'Allowed promotion methods:\n- <s>Cashback</s>\n- Coupons',
      'Allowed: Cashback, Coupons\nAll of the above are subject to approval',
      'Allowed Promotion Methods: Cashback, Social Media\nProhibited Promotion Methods: Loyalty',
      'Allowed Promotion Methods: Cashback, Social Media\nProhibited Promotion Methods: Incentivised traffic',
      '',
      undefined,
      null,
      42,
      {},
    ]) {
      expect(involveTermsAllowCashback(description)).toBe(false);
    }
  });

  it('agrees with the intake answer for every text', () => {
    for (const description of [
      ALLOWED,
      'Allowed promotion methods:\n- Cashback\n- Coupons',
      PROHIBITED,
      UNREADABLE,
      'Allowed promotion methods:\n- <s>Cashback</s>\n- Coupons',
      'Allowed: Cashback, Coupons\nAll of the above are subject to approval',
      'Allowed Promotion Methods: Cashback, Social Media\nProhibited Promotion Methods: Loyalty',
      'Allowed Promotion Methods: Cashback, Social Media\nProhibited Promotion Methods: Incentivised traffic',
      '',
      undefined,
      null,
      42,
      {},
    ]) {
      const intake = involveProgrammeIntake({ description }, ON);
      expect(involveTermsAllowCashback(description)).toBe(
        intake.insert === true && intake.cashbackAllowed === true,
      );
    }
  });
});
