import { Types } from 'mongoose';

import {
  PROGRAMME_RULES_MISSING,
  PROGRAMME_RULES_PROHIBIT_CASHBACK,
  programmeKeyOf,
  programmeRulesAutoLiveGate,
  programmeRulesAutoReturnGate,
  programmeRulesGoLiveBlock,
  programmeRulesStatus,
  storedPartnerTermsText,
  storedTermsReading,
  type OperatorRules,
  type PartnerTermsReading,
} from './programme-rules.policy';

const OPERATOR: OperatorRules = {
  sequence: 1,
  cashback: 'allowed',
  allowed_methods: ['cashback'],
  prohibited_methods: [],
  source_url: 'https://app.involve.asia/publisher/offers/1',
  checked_on: new Date('2026-10-01T00:00:00Z'),
  recorded_at: new Date('2026-10-01T03:00:00Z'),
  recorded_by_label: 'ops',
  note: null,
  against_terms_hash: 'a'.repeat(64),
};

const TERMS: PartnerTermsReading = {
  from: 'sync',
  terms_hash: 'a'.repeat(64),
  cashback: 'prohibited',
  allowed_methods: [],
  prohibited_methods: ['cashback'],
  parse_status: 'parsed',
  seen_at: new Date('2026-10-01T05:00:00Z'),
  sequence: 1,
};

describe('programmeKeyOf (#3130 slice D)', () => {
  it('keys a programme by partner and partner id; a legacy row with no source is Involve', () => {
    expect(programmeKeyOf({ source: 'Involve', offer_id: 4648 })).toEqual({
      source: 'involve',
      programme_id: '4648',
    });
    expect(programmeKeyOf({ offer_id: '5030' })).toEqual({
      source: 'involve',
      programme_id: '5030',
    });
  });

  it('falls back to the row id, and to null when there is nothing to key by', () => {
    const id = new Types.ObjectId();
    expect(programmeKeyOf({ _id: id, source: 'manual' })).toEqual({
      source: 'manual',
      programme_id: `row:${String(id)}`,
    });
    expect(programmeKeyOf({ source: 'manual', offer_id: 0 })).toBeNull();
    expect(programmeKeyOf({ offer_id: 1.5 })).toBeNull();
  });
});

describe('stored partner text', () => {
  it('prefers the partner copy, and reads a legacy Involve description only', () => {
    expect(
      storedPartnerTermsText({ partner_description: 'P', description: 'D' }),
    ).toBe('P');
    expect(storedPartnerTermsText({ description: 'D' })).toBe('D');
    expect(storedPartnerTermsText({ source: 'manual', description: 'D' })).toBe(
      '',
    );
    expect(
      storedTermsReading({ source: 'manual', description: 'D' }),
    ).toBeNull();
    expect(
      storedTermsReading({ description: 'Prohibited: Cashback' }),
    ).toMatchObject({ from: 'stored_text', cashback: 'prohibited' });
  });
});

describe('programmeRulesGoLiveBlock', () => {
  it('blocks without an operator record, even when the partner text allows cashback', () => {
    expect(
      programmeRulesGoLiveBlock({
        operator: null,
        partnerTerms: { ...TERMS, cashback: 'allowed' },
      })?.code,
    ).toBe(PROGRAMME_RULES_MISSING);
  });

  it('blocks a record that prohibits cashback', () => {
    expect(
      programmeRulesGoLiveBlock({
        operator: { ...OPERATOR, cashback: 'prohibited' },
        partnerTerms: null,
      })?.code,
    ).toBe(PROGRAMME_RULES_PROHIBIT_CASHBACK);
  });

  it('lets an operator record made against the current terms decide', () => {
    expect(
      programmeRulesGoLiveBlock({ operator: OPERATOR, partnerTerms: TERMS }),
    ).toBeNull();
  });

  it('blocks when the terms changed since the record and now prohibit, but not when they read unknown', () => {
    const changed = { ...TERMS, terms_hash: 'b'.repeat(64) };
    expect(
      programmeRulesGoLiveBlock({ operator: OPERATOR, partnerTerms: changed })
        ?.code,
    ).toBe(PROGRAMME_RULES_PROHIBIT_CASHBACK);
    expect(
      programmeRulesGoLiveBlock({
        operator: OPERATOR,
        partnerTerms: { ...changed, cashback: 'unknown' },
      }),
    ).toBeNull();
  });
});

describe('programmeRulesStatus', () => {
  it('marks a record older than 31 days as due a re-check', () => {
    const state = { operator: OPERATOR, partnerTerms: null };
    expect(
      programmeRulesStatus(state, new Date('2026-11-01T00:00:00Z')).recheck_due,
    ).toBe(false);
    expect(
      programmeRulesStatus(state, new Date('2026-11-02T00:00:01Z')).recheck_due,
    ).toBe(true);
  });

  it('reports changed terms and a prohibiting reading', () => {
    expect(
      programmeRulesStatus({
        operator: OPERATOR,
        partnerTerms: { ...TERMS, terms_hash: 'b'.repeat(64) },
      }),
    ).toMatchObject({
      has_rules: true,
      cashback: 'allowed',
      terms_changed_since_check: true,
      prohibits_cashback: true,
      go_live_block: PROGRAMME_RULES_PROHIBIT_CASHBACK,
    });
    expect(
      programmeRulesStatus({ operator: OPERATOR, partnerTerms: TERMS }),
    ).toMatchObject({
      terms_changed_since_check: false,
      prohibits_cashback: false,
    });
  });
});

// #4108 N1 (founder decision, 27 Oct): an automatic return of a programme that
// was live before its automatic hide skips only the missing rules record. Every
// other refusal of the go-live gate still applies.
describe('programmeRulesAutoReturnGate (#4108 N1)', () => {
  const NO_OPERATOR = { operator: null, partnerTerms: null };

  it('lets a programme that was live before its hide through with no rules record, and marks it tolerated', () => {
    expect(programmeRulesAutoReturnGate(NO_OPERATOR, true)).toEqual({
      block: null,
      toleratedMissing: true,
    });
    expect(
      programmeRulesAutoReturnGate(
        { operator: null, partnerTerms: { ...TERMS, cashback: 'allowed' } },
        true,
      ),
    ).toEqual({ block: null, toleratedMissing: true });
  });

  it('keeps every check for a programme that was not live before its hide', () => {
    expect(programmeRulesAutoReturnGate(NO_OPERATOR, false)).toEqual({
      block: expect.objectContaining({ code: PROGRAMME_RULES_MISSING }),
      toleratedMissing: false,
    });
  });

  it('still refuses a was-live programme whose partner terms prohibit cashback, with no rules record', () => {
    expect(
      programmeRulesAutoReturnGate(
        { operator: null, partnerTerms: TERMS },
        true,
      ),
    ).toEqual({
      block: expect.objectContaining({
        code: PROGRAMME_RULES_PROHIBIT_CASHBACK,
      }),
      toleratedMissing: false,
    });
  });

  it('still refuses a was-live programme whose rules record prohibits cashback', () => {
    expect(
      programmeRulesAutoReturnGate(
        {
          operator: { ...OPERATOR, cashback: 'prohibited' },
          partnerTerms: null,
        },
        true,
      ).block,
    ).toMatchObject({ code: PROGRAMME_RULES_PROHIBIT_CASHBACK });
  });

  it('lets a was-live programme whose record fits the current terms through, not tolerated', () => {
    expect(
      programmeRulesAutoReturnGate(
        { operator: OPERATOR, partnerTerms: TERMS },
        true,
      ),
    ).toEqual({ block: null, toleratedMissing: false });
  });

  it('still refuses a was-live programme whose terms changed and now prohibit cashback', () => {
    expect(
      programmeRulesAutoReturnGate(
        {
          operator: OPERATOR,
          partnerTerms: { ...TERMS, terms_hash: 'b'.repeat(64) },
        },
        true,
      ).block,
    ).toMatchObject({ code: PROGRAMME_RULES_PROHIBIT_CASHBACK });
  });
});

// #3884 slice 2 (owner rule, 22 Oct 2026): the rules gate for a programme that
// goes live by itself. A reading the sync recorded as allowed passes with no
// operator record; the stored copy of the text never does.
describe('programmeRulesAutoLiveGate (#3884 slice 2)', () => {
  const SYNC_ALLOWS: PartnerTermsReading = {
    ...TERMS,
    cashback: 'allowed',
    allowed_methods: ['cashback'],
    prohibited_methods: [],
  };

  it('passes on the sync-recorded terms alone, and says so', () => {
    expect(
      programmeRulesAutoLiveGate({ operator: null, partnerTerms: SYNC_ALLOWS }),
    ).toEqual({ block: null, viaPartnerTerms: true });
  });

  it('never passes on the stored copy of the text', () => {
    expect(
      programmeRulesAutoLiveGate({
        operator: null,
        partnerTerms: { ...SYNC_ALLOWS, from: 'stored_text' },
      }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_MISSING });
  });

  it('keeps the missing record for unknown terms and for no terms', () => {
    expect(
      programmeRulesAutoLiveGate({
        operator: null,
        partnerTerms: { ...SYNC_ALLOWS, cashback: 'unknown' },
      }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_MISSING });
    expect(
      programmeRulesAutoLiveGate({ operator: null, partnerTerms: null }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_MISSING });
  });

  it('refuses sync-recorded terms that prohibit cashback', () => {
    expect(
      programmeRulesAutoLiveGate({ operator: null, partnerTerms: TERMS }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_PROHIBIT_CASHBACK });
  });

  it('lets an operator record that fits the terms decide, without the partner-terms pass', () => {
    expect(
      programmeRulesAutoLiveGate({ operator: OPERATOR, partnerTerms: null }),
    ).toEqual({ block: null, viaPartnerTerms: false });
  });

  it('refuses a prohibiting operator record even when the sync terms allow cashback', () => {
    expect(
      programmeRulesAutoLiveGate({
        operator: { ...OPERATOR, cashback: 'prohibited' },
        partnerTerms: SYNC_ALLOWS,
      }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_PROHIBIT_CASHBACK });
  });

  it('refuses an operator record whose terms changed and now prohibit cashback', () => {
    expect(
      programmeRulesAutoLiveGate({
        operator: OPERATOR,
        partnerTerms: { ...TERMS, terms_hash: 'b'.repeat(64) },
      }).block,
    ).toMatchObject({ code: PROGRAMME_RULES_PROHIBIT_CASHBACK });
  });
});
