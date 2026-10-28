import type { ManagedAffiliateSyncUpdate } from './affiliate-commercial-sync';
import {
  accesstradeProgrammeIntake,
  involveProgrammeIntake,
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
