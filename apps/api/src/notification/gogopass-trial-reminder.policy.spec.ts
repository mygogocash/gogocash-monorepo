import { Types } from 'mongoose';

import {
  GOGOPASS_TRIAL_REMINDER_EVENT,
  decideGoGoPassTrialReminder,
  goGoPassTrialReminderEndDateRange,
  isGoGoPassTrialReminderEnabled,
  isWithinGoGoPassTrialReminderSendingHours,
  type GoGoPassTrialReminderCandidate,
  type GoGoPassTrialReminderScope,
} from './gogopass-trial-reminder.policy';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const USER_ID = new Types.ObjectId().toHexString();
const SCOPE: GoGoPassTrialReminderScope = {
  acceptedEnvironment: 'production',
  entitlementId: 'gogopass',
  productIds: ['gogopass_monthly_thb_v2', 'gogopass_annual_thb_v2'],
};

// 10:00 Bangkok on 27 Oct 2026 (UTC+7, no DST).
const NOW = new Date('2026-10-27T03:00:00.000Z');
// The trial started a month earlier; it ends 30 Oct 2026 at 10:00 Bangkok.
const TRIAL_STARTED = new Date('2026-09-30T03:00:00.000Z');
const TRIAL_ENDS = new Date('2026-10-30T03:00:00.000Z');

function trialMembership(
  overrides: Partial<GoGoPassTrialReminderCandidate> = {},
): GoGoPassTrialReminderCandidate {
  return {
    _id: new Types.ObjectId(),
    user_id: new Types.ObjectId(USER_ID),
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly_thb_v2',
    provider_environment: 'production',
    provider_period_type: 'trial',
    provider_store: 'app_store',
    will_renew: true,
    end_date: TRIAL_ENDS,
    original_purchase_at: TRIAL_STARTED,
    last_verified_at: new Date(NOW.getTime() - 2 * HOUR),
    ...overrides,
  };
}

describe('GoGoPass trial reminder policy', () => {
  describe('flag (GOGOPASS_TRIAL_REMINDER_ENABLED)', () => {
    it('given no value > then the reminder is off', () => {
      expect(isGoGoPassTrialReminderEnabled({})).toBe(false);
    });

    it.each(['1', 'true', 'TRUE', ' yes '])(
      'given the documented enable spelling %p > then it is on',
      (raw) => {
        expect(
          isGoGoPassTrialReminderEnabled({
            GOGOPASS_TRIAL_REMINDER_ENABLED: raw,
          }),
        ).toBe(true);
      },
    );

    it.each(['', '0', 'false', 'no', 'on', 'enabled', 'ture', 'undefined'])(
      'given %p > then it stays off (fail closed on typos)',
      (raw) => {
        expect(
          isGoGoPassTrialReminderEnabled({
            GOGOPASS_TRIAL_REMINDER_ENABLED: raw,
          }),
        ).toBe(false);
      },
    );
  });

  describe('sending hours (Bangkok clock)', () => {
    it.each([
      ['09:00', '2026-10-27T02:00:00.000Z', true],
      ['20:59', '2026-10-27T13:59:00.000Z', true],
      ['21:00', '2026-10-27T14:00:00.000Z', false],
      ['03:00', '2026-10-26T20:00:00.000Z', false],
      ['08:59', '2026-10-27T01:59:00.000Z', false],
    ])('given %s in Bangkok > then sending is %p', (_label, iso, expected) => {
      expect(isWithinGoGoPassTrialReminderSendingHours(new Date(iso))).toBe(
        expected,
      );
    });
  });

  describe('end date pre-filter', () => {
    it('given now > then the range starts 24h out and stops before the fourth Bangkok midnight', () => {
      const range = goGoPassTrialReminderEndDateRange(NOW);
      expect(range.after.toISOString()).toBe('2026-10-28T03:00:00.000Z');
      // 31 Oct 2026 00:00 Bangkok: any trial ending before it is at most three
      // Bangkok calendar days away.
      expect(range.before.toISOString()).toBe('2026-10-30T17:00:00.000Z');
    });
  });

  describe('decision', () => {
    it('given an auto-renewing trial ending in 3 Bangkok days > then it sends once per trial', () => {
      const decision = decideGoGoPassTrialReminder(
        trialMembership(),
        SCOPE,
        NOW,
      );

      expect(decision).toEqual({
        send: true,
        userId: USER_ID,
        occurrenceId: `gogopass-trial:${USER_ID}:${TRIAL_STARTED.getTime()}`,
        vars: { endsAt: TRIAL_ENDS.toISOString(), store: 'app_store' },
      });
      expect(GOGOPASS_TRIAL_REMINDER_EVENT).toBe('gogopass.trial_ending');
    });

    it('given the same trial on a later tick > then the occurrence id is unchanged', () => {
      const first = decideGoGoPassTrialReminder(trialMembership(), SCOPE, NOW);
      const later = decideGoGoPassTrialReminder(
        trialMembership(),
        SCOPE,
        new Date(NOW.getTime() + 5 * HOUR),
      );
      expect(first.send && later.send).toBe(true);
      expect(first).toMatchObject({
        occurrenceId: (later as { occurrenceId: string }).occurrenceId,
      });
    });

    it('given a later trial for the same member > then it is a different occurrence', () => {
      const secondTrialStart = new Date('2027-09-30T03:00:00.000Z');
      const later = new Date('2027-10-27T03:00:00.000Z');
      const decision = decideGoGoPassTrialReminder(
        trialMembership({
          original_purchase_at: secondTrialStart,
          end_date: new Date('2027-10-30T03:00:00.000Z'),
          last_verified_at: new Date(later.getTime() - HOUR),
        }),
        SCOPE,
        later,
      );
      expect(decision).toMatchObject({
        send: true,
        occurrenceId: `gogopass-trial:${USER_ID}:${secondTrialStart.getTime()}`,
      });
    });

    it.each([
      ['play_store', 'play_store'],
      ['rc_billing', 'web'],
      ['stripe', 'web'],
      ['mac_app_store', 'app_store'],
    ])(
      'given the %s store > then the cancel instructions name %s',
      (raw, kind) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ provider_store: raw }),
            SCOPE,
            NOW,
          ),
        ).toMatchObject({ send: true, vars: { store: kind } });
      },
    );

    describe('window', () => {
      it('given a trial ending 4 Bangkok days out > then it is too early', () => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ end_date: new Date('2026-10-31T03:00:00.000Z') }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'outside_window' });
      });

      it('given a trial ending late on the third Bangkok day > then it is inside the window', () => {
        // 30 Oct 23:30 Bangkok — still "three days before" on the calendar.
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ end_date: new Date('2026-10-30T16:30:00.000Z') }),
            SCOPE,
            NOW,
          ),
        ).toMatchObject({ send: true });
      });

      it('given a trial ending just after the fourth Bangkok midnight > then it waits for tomorrow', () => {
        // 31 Oct 00:30 Bangkok is only ~86h away but four calendar days out.
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ end_date: new Date('2026-10-30T17:30:00.000Z') }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'outside_window' });
      });

      it('given less than 24h left > then a reminder could not be acted on and is not sent', () => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({
              end_date: new Date(NOW.getTime() + 23 * HOUR),
            }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'outside_window' });
      });

      it('given an ended trial > then nothing is sent', () => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ end_date: new Date(NOW.getTime() - DAY) }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'outside_window' });
      });
    });

    it.each([
      ['intro', 'not_trial'],
      ['normal', 'not_trial'],
      ['prepaid', 'not_trial'],
      [undefined, 'not_trial'],
      ['TRIAL_ISH', 'not_trial'],
    ])(
      'given period type %p > then it is not a trial reminder (%s)',
      (periodType, reason) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ provider_period_type: periodType }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason });
      },
    );

    it.each([false, undefined, null, 'true'])(
      'given will_renew %p > then no charge is certain, so no "you will be charged" reminder',
      (willRenew) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ will_renew: willRenew }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'will_not_renew' });
      },
    );

    it.each([
      ['source admin', { source: 'admin' }],
      ['status expired', { status: 'expired' }],
      ['another entitlement', { provider_entitlement_id: 'other' }],
      ['a product off the allowlist', { provider_product_id: 'gogopass_pro' }],
      ['the sandbox environment', { provider_environment: 'sandbox' }],
    ] as const)(
      'given %s > then it is not a GoGoPass subscription this API honours',
      (_label, overrides) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership(
              overrides as Partial<GoGoPassTrialReminderCandidate>,
            ),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'not_gogopass_subscription' });
      },
    );

    it.each(['promotional', 'amazon', '', undefined])(
      'given store %p > then no store charge follows the trial, so nothing is sent',
      (store) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ provider_store: store }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'no_billing_store' });
      },
    );

    it('given benefits were terminated (refund) > then nothing is sent', () => {
      expect(
        decideGoGoPassTrialReminder(
          trialMembership({
            benefits_terminated_at: new Date(NOW.getTime() - HOUR),
          }),
          SCOPE,
          NOW,
        ),
      ).toEqual({ send: false, reason: 'benefits_terminated' });
    });

    it.each([
      ['unverified for more than 24h', new Date(NOW.getTime() - 25 * HOUR)],
      ['never verified', undefined],
      ['an invalid verification time', new Date('nope')],
    ])(
      'given a row %s > then the renewal state may be out of date, so nothing is sent',
      (_label, lastVerifiedAt) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership({ last_verified_at: lastVerifiedAt }),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'stale_verification' });
      },
    );

    it.each([
      ['no user id', { user_id: undefined }],
      ['a non-ObjectId user id', { user_id: 'not-an-id' }],
      ['no original purchase time', { original_purchase_at: undefined }],
      ['an invalid original purchase time', { original_purchase_at: 'soon' }],
      ['an invalid end date', { end_date: 'later' }],
    ] as const)(
      'given %s > then there is no stable per-trial identity, so nothing is sent',
      (_label, overrides) => {
        expect(
          decideGoGoPassTrialReminder(
            trialMembership(
              overrides as Partial<GoGoPassTrialReminderCandidate>,
            ),
            SCOPE,
            NOW,
          ),
        ).toEqual({ send: false, reason: 'invalid_identity' });
      },
    );
  });
});
