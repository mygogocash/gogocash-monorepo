import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import {
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePayoutRepairMode,
} from './purchase-payout-repair';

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
