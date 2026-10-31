import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import {
  memberPurchasePointsOwedFilter,
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePayoutRepairMode,
  purchasePointsUnpaidFilter,
} from './purchase-payout-repair';
import { ConversionSchema } from '../withdraw/schemas/conversion.schema';

/**
 * The nightly purchase payout — the scan that grants a member's cashback
 * points, their referral bonus and the confirmation notice — has been finding
 * nothing to pay, for two independent reasons (audited 2026-09-18):
 *
 *  1. It only considers rows stamped `ready`, and the only code that stamps
 *     them is a hand-run file with no schedule.
 *  2. It only looks back 10 days from the day the friend SHOPPED, while a shop
 *     takes weeks to confirm — so by the time the money is real the purchase is
 *     already outside the window.
 *
 * Repairing both at once could release a backlog of real payments in one night,
 * so the repair is off by default and reports before it writes, exactly like the
 * referral attribution reconciler.
 */

const NOW = new Date('2026-09-19T00:00:00.000Z');

describe('purchasePayoutRepairMode', () => {
  it('given nothing set > then off, so merging this changes no behaviour', () => {
    expect(purchasePayoutRepairMode({ cronEnabled: true })).toBe('off');
  });

  it('given this stack does not own scheduled work > then off whatever the flag says', () => {
    expect(
      purchasePayoutRepairMode({ cronEnabled: false, repair: 'apply' }),
    ).toBe('off');
  });

  it('given the flag is on but not the write word > then dry', () => {
    expect(purchasePayoutRepairMode({ cronEnabled: true, repair: 'dry' })).toBe(
      'dry',
    );
  });

  it('given the literal write word > then apply', () => {
    expect(
      purchasePayoutRepairMode({ cronEnabled: true, repair: ' APPLY ' }),
    ).toBe('apply');
  });

  it('given a near miss > then dry, never apply', () => {
    // Same idiom as every money switch here: a typo reports, it never pays.
    for (const raw of ['1', 'true', 'yes', 'appl']) {
      expect(purchasePayoutRepairMode({ cronEnabled: true, repair: raw })).toBe(
        'dry',
      );
    }
  });

  it('given an empty flag > then off, the same as unset', () => {
    // Not a near miss: a blank value is somebody clearing the switch, and that
    // has to mean the untouched behaviour rather than a surprise dry run.
    expect(purchasePayoutRepairMode({ cronEnabled: true, repair: '   ' })).toBe(
      'off',
    );
  });
});

describe('purchaseAwardWindow', () => {
  it('given a purchase approved inside the window but bought long before > then it is still in scope', () => {
    // The whole bug: shops confirm weeks late. Anchoring on the shopping date
    // put the money permanently out of reach.
    const clause = purchaseAwardWindow({ now: NOW, windowDays: 30 });
    const cutoff = new Date('2026-08-20T00:00:00.000Z');
    expect(JSON.stringify(clause)).toContain('lifecycle_occurred_at');
    const [approved] = clause.$or as Record<string, any>[];
    expect(approved.lifecycle_occurred_at.$gte.getTime()).toBe(
      cutoff.getTime(),
    );
  });

  it('given a row with no approval time recorded > then it falls back to the purchase date', () => {
    const clause = purchaseAwardWindow({ now: NOW, windowDays: 30 });
    const fallback = (clause.$or as Record<string, any>[])[1];
    expect(fallback.lifecycle_occurred_at).toEqual({ $exists: false });
    expect(fallback.datetime_conversion.$gte).toBeInstanceOf(Date);
  });

  it('given any window > then nothing dated in the future is ever in scope', () => {
    const clause = purchaseAwardWindow({ now: NOW, windowDays: 30 });
    const [approved, fallback] = clause.$or as Record<string, any>[];
    expect(approved.lifecycle_occurred_at.$lt.getTime()).toBe(NOW.getTime());
    expect(fallback.datetime_conversion.$lt.getTime()).toBe(NOW.getTime());
  });
});

describe('planPurchasePayoutStamp', () => {
  const conversion = {
    _id: 'c1',
    conversion_id: 991,
    source: 'involve',
    provider_account: 'default',
    payout: 1000,
  };

  it('given an unstamped purchase > then it is stamped with the key the writer will recompute', () => {
    // The writer refuses to pay unless the STORED key equals the key it derives
    // itself, so a stamp that guesses differently would block payment forever.
    const planned = planPurchasePayoutStamp(conversion, NOW);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.payoutKey).toBe(legacyPurchasePointKey(conversion));
    expect(planned.update).toMatchObject({
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_payout_key: planned.payoutKey,
    });
  });

  it('#3100 slice 3 > given an unstamped purchase > then the stamp marks it balance-only, so the writer credits the balance and no leaderboard month', () => {
    const planned = planPurchasePayoutStamp(conversion, NOW);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.update.legacy_point_balance_only).toBe(true);
  });

  it('#3100 slice 3 > the Conversion schema declares the balance-only mark, because the strict schema would drop an undeclared field from the stamp', () => {
    expect(ConversionSchema.path('legacy_point_balance_only')?.instance).toBe(
      'Boolean',
    );
  });

  it('given a purchase already paid > then it is refused, so nothing is paid twice', () => {
    const planned = planPurchasePayoutStamp(
      { ...conversion, add_point: true },
      NOW,
    );
    expect(planned).toEqual({ ok: false, reason: 'already_paid' });
  });

  it('given a purchase already stamped ready > then it is left alone', () => {
    const planned = planPurchasePayoutStamp(
      {
        ...conversion,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key: legacyPurchasePointKey(conversion),
      },
      NOW,
    );
    expect(planned).toEqual({ ok: false, reason: 'already_ready' });
  });

  it('given a row quarantined by the reconciler > then it is never re-stamped', () => {
    // Quarantine means a human decided this row is wrong. Stamping it would
    // overrule that silently.
    const planned = planPurchasePayoutStamp(
      { ...conversion, legacy_point_reconciliation_status: 'quarantined' },
      NOW,
    );
    expect(planned).toEqual({ ok: false, reason: 'quarantined' });
  });

  it('given a purchase with no payout > then it is refused rather than stamped at zero', () => {
    const planned = planPurchasePayoutStamp({ ...conversion, payout: 0 }, NOW);
    expect(planned).toEqual({ ok: false, reason: 'no_payout' });
  });
});

/*
 * #3100: the filters the points-owed audit and the 06:00 report read with. The
 * money conditions must match the nightly scan's own, so the two cannot count
 * different rows.
 */
describe('#3100 purchasePointsUnpaidFilter', () => {
  it('given the money conditions the nightly scan shares > then it equals them exactly', () => {
    expect(purchasePointsUnpaidFilter()).toEqual({
      conversion_status: { $in: ['approved', 'paid'] },
      add_point: { $ne: true },
      payout: { $gt: 0 },
    });
  });

  it('given a caller mutated its result > then the next call is pristine, because Mongoose mutates filters in place', () => {
    const pristine = {
      conversion_status: { $in: ['approved', 'paid'] },
      add_point: { $ne: true },
      payout: { $gt: 0 },
    };
    const first = purchasePointsUnpaidFilter() as Record<string, any>;
    first.conversion_status.$in.push('mutated');
    first.add_point.$ne = false;
    first.payout.$gt = 999;
    expect(purchasePointsUnpaidFilter()).toEqual(pristine);
  });
});

describe('#3100 memberPurchasePointsOwedFilter', () => {
  const clauses = () =>
    (memberPurchasePointsOwedFilter() as { $and: Record<string, any>[] }).$and;

  it('given a member purchase still owed its points > then it is an $and of the unpaid money conditions and the member rules', () => {
    expect(Object.keys(memberPurchasePointsOwedFilter())).toEqual(['$and']);
    expect(clauses()).toContainEqual(purchasePointsUnpaidFilter());
    expect(clauses()).toContainEqual({ quest_synthetic_reward: { $ne: true } });
    expect(clauses()).toContainEqual({
      offer_name: {
        $nin: ['reward_conversion_quest', 'referral_bonus_conversion'],
      },
    });
    expect(clauses()).toContainEqual({
      legacy_point_reconciliation_status: { $ne: 'quarantined' },
    });
    expect(clauses()).toContainEqual({
      $or: [
        { user_id: { $exists: true, $ne: null } },
        { aff_sub1: { $regex: '^user_id:[0-9a-fA-F]{24}$' } },
      ],
    });
  });

  it('given a guest click with the user_id:guest sentinel > then the member pattern does not match it', () => {
    const memberOr = clauses().find((clause) => '$or' in clause) as {
      $or: Record<string, any>[];
    };
    const pattern = new RegExp(memberOr.$or[1].aff_sub1.$regex as string);
    expect(pattern.test('user_id:guest')).toBe(false);
    expect(pattern.test('user_id:6650a1b2c3d4e5f607182930')).toBe(true);
  });

  it('given a caller mutated its result > then the next call is pristine', () => {
    const pristine = JSON.parse(
      JSON.stringify(memberPurchasePointsOwedFilter()),
    );
    const first = memberPurchasePointsOwedFilter() as {
      $and: Record<string, any>[];
    };
    first.$and[0].conversion_status.$in.push('mutated');
    first.$and[1].quest_synthetic_reward.$ne = false;
    first.$and.push({ mutated: true });
    expect(memberPurchasePointsOwedFilter()).toEqual(pristine);
  });
});
