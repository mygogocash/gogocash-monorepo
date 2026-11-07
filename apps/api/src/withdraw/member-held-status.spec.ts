import { AdminMoneyOperationsService } from 'src/admin/money-operations/admin-money-operations.service';
import { RELEASABLE_QUARANTINE_REASONS } from 'src/common/conversion-status';

import { isHoldStillUnderReview } from './member-held-status';

const HELD = {
  conversion_status: 'quarantined',
  original_conversion_status: 'approved',
};
const OPEN = { flag_reason: 'unmatched_attribution' };
const RECEIPT = {
  at: new Date('2026-10-20T03:00:00Z'),
  by: 'ops-reviewer',
  reason: 'unmatched_attribution',
};

describe('isHoldStillUnderReview', () => {
  it('isHoldStillUnderReview > given an open attribution hold the partner approved > then it is still under review', () => {
    expect(isHoldStillUnderReview(HELD, OPEN)).toBe(true);
  });

  it('isHoldStillUnderReview > given every releasable reason and original > then it is still under review', () => {
    expect(RELEASABLE_QUARANTINE_REASONS).toEqual(
      expect.arrayContaining([
        'unmatched_attribution',
        'predates_mint',
        'unconfirmed_first_approval',
      ]),
    );
    for (const reason of RELEASABLE_QUARANTINE_REASONS) {
      for (const original of ['approved', 'pending']) {
        expect(
          isHoldStillUnderReview(
            {
              conversion_status: 'quarantined',
              original_conversion_status: original,
            },
            { flag_reason: reason },
          ),
        ).toBe(true);
      }
    }
  });

  it('isHoldStillUnderReview > given a refusal fact that is missing or null > then it is still under review', () => {
    expect(
      isHoldStillUnderReview(HELD, {
        ...OPEN,
        release_refused_reason: undefined,
      }),
    ).toBe(true);
    expect(
      isHoldStillUnderReview(HELD, { ...OPEN, release_refused_reason: null }),
    ).toBe(true);
  });

  /*
   * #5185 review round 1 (L2): the release and the Keep write only where the
   * row has no receipt at all, so a malformed one closes the hold, as on the
   * Held screen. A null one is not a receipt: a projection of a missing field
   * may read null, and no writer stores one.
   */
  it('isHoldStillUnderReview > given a receipt no release could have written > then the hold is closed, as on the Held screen', () => {
    const malformed: unknown[] = [
      { at: 'not a date', by: 'x', reason: 'unmatched_attribution' },
      { ...RECEIPT, by: ' ' },
      { ...RECEIPT, reason: 'order_compensated' },
      'released',
    ];
    for (const holdRelease of malformed) {
      expect(
        isHoldStillUnderReview(HELD, { ...OPEN, hold_release: holdRelease }),
      ).toBe(false);
    }
  });

  it('isHoldStillUnderReview > given a receipt that reads null > then it is ignored, as a projection of a missing field', () => {
    expect(isHoldStillUnderReview(HELD, { ...OPEN, hold_release: null })).toBe(
      true,
    );
  });

  it('isHoldStillUnderReview > given frozen inputs > then it is still under review', () => {
    const row = Object.freeze({ ...HELD });
    const facts = Object.freeze({ ...OPEN });
    expect(isHoldStillUnderReview(row, facts)).toBe(true);
  });

  it('isHoldStillUnderReview > given a partner refusal before the hold > then it is not under review', () => {
    for (const original of ['rejected', 'reversed', 'cancelled', 'declined']) {
      expect(
        isHoldStillUnderReview(
          {
            conversion_status: 'quarantined',
            original_conversion_status: original,
          },
          OPEN,
        ),
      ).toBe(false);
    }
  });

  it('isHoldStillUnderReview > given no original a release could restore > then it is not under review', () => {
    const originals: unknown[] = [
      undefined,
      null,
      '',
      'processing',
      'paid',
      'Approved',
      ' approved',
    ];
    for (const original of originals) {
      expect(
        isHoldStillUnderReview(
          {
            conversion_status: 'quarantined',
            original_conversion_status: original,
          },
          OPEN,
        ),
      ).toBe(false);
    }
  });

  it('isHoldStillUnderReview > given a hold no release can pay > then it is not under review', () => {
    const reasons: unknown[] = [
      'unattributed_manual_link',
      'unattributed_guest_click',
      'order_compensated',
      'amount_out_of_range',
      'forged_quest_reward_name',
      'activation_user_mismatch',
      'manual_activation_identity_mismatch',
      'manual_activation_expired',
      'manual_activation_receipt_required',
      'activation_receipt_unresolved',
      'missing_merchant_id',
      'some_future_reason',
      '',
      null,
      undefined,
    ];
    for (const reason of reasons) {
      expect(isHoldStillUnderReview(HELD, { flag_reason: reason })).toBe(false);
    }
  });

  it('isHoldStillUnderReview > given a release refused before > then it is not under review', () => {
    for (const refusal of [
      'original_status_not_releasable',
      'lifecycle_quarantined',
      'lifecycle_rejected',
    ]) {
      expect(
        isHoldStillUnderReview(HELD, {
          ...OPEN,
          release_refused_reason: refusal,
        }),
      ).toBe(false);
    }
  });

  it('isHoldStillUnderReview > given a release receipt > then it is not under review', () => {
    expect(
      isHoldStillUnderReview(HELD, { ...OPEN, hold_release: RECEIPT }),
    ).toBe(false);
    expect(
      isHoldStillUnderReview(HELD, {
        ...OPEN,
        hold_release: { ...RECEIPT, at: '2026-10-20T03:00:00.000Z' },
      }),
    ).toBe(false);
  });

  it('isHoldStillUnderReview > given a row that is not held > then it is not under review', () => {
    const statuses: unknown[] = [
      'pending',
      'approved',
      'rejected',
      'Quarantined',
      ' quarantined',
      '',
      undefined,
    ];
    for (const status of statuses) {
      expect(
        isHoldStillUnderReview(
          { conversion_status: status, original_conversion_status: 'approved' },
          OPEN,
        ),
      ).toBe(false);
    }
  });

  describe('parity with the Held screen', () => {
    /**
     * The Held screen's own release check (#2889). It is private and reads no
     * instance state, so it is called on the prototype. If it is renamed or
     * starts reading `this`, this test fails, which is the point.
     */
    const heldScreen = AdminMoneyOperationsService.prototype as unknown as {
      heldReleaseRefusal(row: Record<string, unknown>): string | null;
    };

    it('isHoldStillUnderReview > given every combination of stored facts > then it agrees with the Held screen release check', () => {
      const mismatches: string[] = [];
      let pendingCount = 0;
      const statuses: unknown[] = [
        'quarantined',
        'pending',
        'approved',
        'Quarantined',
        undefined,
      ];
      const reasons: unknown[] = [
        ...RELEASABLE_QUARANTINE_REASONS,
        'order_compensated',
        'amount_out_of_range',
        'activation_user_mismatch',
        'unattributed_manual_link',
        undefined,
      ];
      const originals: unknown[] = [
        'approved',
        'pending',
        'rejected',
        'processing',
        '',
        undefined,
      ];
      const refusals: unknown[] = [undefined, 'lifecycle_quarantined'];
      const receipts: unknown[] = [undefined, RECEIPT, { ...RECEIPT, by: ' ' }];
      for (const status of statuses) {
        for (const reason of reasons) {
          for (const original of originals) {
            for (const refusal of refusals) {
              for (const receipt of receipts) {
                const raw: Record<string, unknown> = {};
                if (original !== undefined) {
                  raw.original_conversion_status = original;
                }
                if (refusal !== undefined) {
                  raw.release_refused_reason = refusal;
                }
                const stored: Record<string, unknown> = {
                  conversion_status: status,
                  flag_reason: reason,
                  ingest_fx_pending: false,
                  raw,
                };
                if (receipt !== undefined) {
                  stored.hold_release = receipt;
                }
                const member = isHoldStillUnderReview(
                  {
                    conversion_status: status,
                    original_conversion_status: original,
                  },
                  {
                    flag_reason: reason,
                    release_refused_reason: refusal,
                    hold_release: receipt,
                  },
                );
                const screen = heldScreen.heldReleaseRefusal(stored) === null;
                if (member !== screen) {
                  mismatches.push(
                    JSON.stringify({
                      status,
                      reason,
                      original,
                      refusal,
                      receipt,
                    }),
                  );
                }
                if (member) {
                  pendingCount += 1;
                }
              }
            }
          }
        }
      }
      expect(mismatches).toEqual([]);
      // 6 = quarantined x 3 releasable reasons x 2 releasable originals x no
      // refusal x no receipt. A malformed receipt closes the hold on both
      // sides (#5185 review round 1, L2). The count keeps the test from
      // passing on an empty rule.
      expect(pendingCount).toBe(6);
    });

    it('isHoldStillUnderReview > given a row waiting for an FX rate > then it counts, and the Held screen names fx_pending', () => {
      const fxHeld = {
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        ingest_fx_pending: true,
        raw: { original_conversion_status: 'approved' },
      };
      expect(heldScreen.heldReleaseRefusal(fxHeld)).toBe('fx_pending');
      expect(isHoldStillUnderReview(HELD, OPEN)).toBe(true);
    });
  });
});
