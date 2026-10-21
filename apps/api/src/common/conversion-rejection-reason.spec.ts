import {
  classifyRejectionReason,
  CONVERSION_REJECTION_REASON_TYPES,
  isConversionRejectionReasonType,
  MAX_PARTNER_NOTE_KEY_LENGTH,
  partnerNoteKey,
  resolveMemberRejectionFields,
  shouldStampRejectionReasonType,
  withoutPartnerRejectionNote,
} from './conversion-rejection-reason';

const KNOWN_INVOLVE_NOTE = 'Not match with advertiser report';

describe('conversion rejection reason types (#3131)', () => {
  it('lists the six owner-decided types', () => {
    expect([...CONVERSION_REJECTION_REASON_TYPES]).toEqual([
      'cancelled_or_returned',
      'another_link',
      'item_no_earn',
      'shop_cant_find',
      'repeat',
      'other',
    ]);
    for (const type of CONVERSION_REJECTION_REASON_TYPES) {
      expect(isConversionRejectionReasonType(type)).toBe(true);
    }
    for (const probe of ['unknown', '', null, undefined, 1, 'OTHER']) {
      expect(isConversionRejectionReasonType(probe)).toBe(false);
    }
  });

  it('keys notes the way the app #3052 map does, and caps their length', () => {
    expect(partnerNoteKey('  Not  match with Advertiser   Report. ')).toBe(
      'not match with advertiser report',
    );
    expect(partnerNoteKey('x'.repeat(2_000))).toHaveLength(
      MAX_PARTNER_NOTE_KEY_LENGTH,
    );
  });

  describe('classifyRejectionReason', () => {
    it('types the known Involve note as shop_cant_find, whatever its casing', () => {
      for (const note of [
        KNOWN_INVOLVE_NOTE,
        'NOT MATCH WITH ADVERTISER REPORT.',
      ]) {
        expect(classifyRejectionReason({ note, status: 'rejected' })).toEqual({
          type: 'shop_cant_find',
          unmapped: false,
          noteKey: 'not match with advertiser report',
        });
      }
    });

    it.each([
      ['Order cancelled by buyer', 'cancelled_or_returned'],
      ['Item returned and refunded', 'cancelled_or_returned'],
      ['Clicked another link before payment', 'another_link'],
      ['Not tracked: last click went to a coupon site', 'another_link'],
      ['SKU not eligible for commission', 'item_no_earn'],
      ['Category excluded from the programme', 'item_no_earn'],
      ['Order not found in advertiser system', 'shop_cant_find'],
      ['Duplicate conversion', 'repeat'],
      ['Order already claimed', 'repeat'],
    ] as const)('types "%s" as %s', (note, type) => {
      expect(classifyRejectionReason({ note, status: 'rejected' })).toEqual(
        expect.objectContaining({ type, unmapped: false }),
      );
    });

    it('puts a note the rules cannot sort on the team list as other', () => {
      expect(
        classifyRejectionReason({
          note: 'Invalid transaction per advertiser',
          status: 'rejected',
        }),
      ).toEqual({
        type: 'other',
        unmapped: true,
        noteKey: 'invalid transaction per advertiser',
      });
    });

    it('falls back on a cancelled or reversed status when the note is empty, and queues nothing', () => {
      expect(
        classifyRejectionReason({ note: '', status: 'cancelled' }),
      ).toEqual({
        type: 'cancelled_or_returned',
        unmapped: false,
        noteKey: '',
      });
      expect(
        classifyRejectionReason({ note: '  ', status: ' Reversed ' }).type,
      ).toBe('cancelled_or_returned');
      expect(classifyRejectionReason({ status: 'rejected' })).toEqual({
        type: 'other',
        unmapped: false,
        noteKey: '',
      });
      // A non-string note (a malformed feed row) is treated as empty.
      expect(
        classifyRejectionReason({ note: { text: 'x' }, status: 'rejected' }),
      ).toEqual({ type: 'other', unmapped: false, noteKey: '' });
    });

    it('treats a merchant order code in the remark as no note, so it is never queued', () => {
      for (const note of ['QXK680118', 'CPTH7021801875', 'order_123-abc']) {
        expect(classifyRejectionReason({ note, status: 'rejected' })).toEqual({
          type: 'other',
          unmapped: false,
          noteKey: '',
        });
      }
      expect(
        classifyRejectionReason({ note: 'QXK680118', status: 'cancelled' })
          .type,
      ).toBe('cancelled_or_returned');
      // A one-word note without a digit is still a note.
      expect(
        classifyRejectionReason({ note: 'Fraudulent', status: 'rejected' }),
      ).toEqual({ type: 'other', unmapped: true, noteKey: 'fraudulent' });
    });

    it('lets a team mapping win over the built-in rules, and ignores an invalid one', () => {
      expect(
        classifyRejectionReason({
          note: KNOWN_INVOLVE_NOTE,
          overrides: { 'not match with advertiser report': 'another_link' },
        }).type,
      ).toBe('another_link');
      expect(
        classifyRejectionReason({
          note: KNOWN_INVOLVE_NOTE,
          overrides: {
            'not match with advertiser report': 'bogus' as never,
          },
        }).type,
      ).toBe('shop_cant_find');
    });
  });

  describe('shouldStampRejectionReasonType', () => {
    it('stamps a store refusal only', () => {
      for (const status of [
        'rejected',
        'failed',
        'cancelled',
        'declined',
        'reversed',
        ' Rejected ',
      ]) {
        expect(
          shouldStampRejectionReasonType({ conversion_status: status }),
        ).toBe(true);
      }
      for (const status of [
        'pending',
        'approved',
        'paid',
        'quarantined',
        '',
        undefined,
      ]) {
        expect(
          shouldStampRejectionReasonType({ conversion_status: status }),
        ).toBe(false);
      }
    });

    it('never stamps a payout GoGoCash minted', () => {
      expect(
        shouldStampRejectionReasonType({
          conversion_status: 'rejected',
          offer_name: 'referral_bonus_conversion',
        }),
      ).toBe(false);
      expect(
        shouldStampRejectionReasonType({
          conversion_status: 'rejected',
          quest_synthetic_reward: true,
        }),
      ).toBe(false);
    });
  });

  describe('resolveMemberRejectionFields', () => {
    const rejectedShopee = {
      conversion_status: 'rejected',
      affiliate_remarks: KNOWN_INVOLVE_NOTE,
      offer_name: 'Shopee TH - CPS',
      offer_name_display: 'Shopee TH - CPS',
    };

    it('returns the type and the shop name, never the partner note', () => {
      const fields = resolveMemberRejectionFields(rejectedShopee);
      expect(fields).toEqual({
        rejection_reason_type: 'shop_cant_find',
        rejection_brand: 'Shopee',
      });
      expect(JSON.stringify(fields).toLowerCase()).not.toContain('advertiser');
    });

    it('prefers the stored type over the note', () => {
      expect(
        resolveMemberRejectionFields({
          ...rejectedShopee,
          rejection_reason_type: 'repeat',
        }).rejection_reason_type,
      ).toBe('repeat');
      // A stored value that is not a type is ignored, and the note decides.
      expect(
        resolveMemberRejectionFields({
          ...rejectedShopee,
          rejection_reason_type: 'garbage',
        }).rejection_reason_type,
      ).toBe('shop_cant_find');
    });

    it('types a hold whose network status was a refusal, as the app reads it as Failed', () => {
      expect(
        resolveMemberRejectionFields({
          ...rejectedShopee,
          conversion_status: 'quarantined',
          original_conversion_status: 'cancelled',
          affiliate_remarks: '',
        }).rejection_reason_type,
      ).toBe('cancelled_or_returned');
    });

    it('gives nothing to an open order, a plain hold or a minted payout', () => {
      const none = { rejection_reason_type: null, rejection_brand: null };
      for (const row of [
        { ...rejectedShopee, conversion_status: 'pending' },
        { ...rejectedShopee, conversion_status: 'approved' },
        {
          ...rejectedShopee,
          conversion_status: 'quarantined',
          original_conversion_status: 'pending',
        },
        { ...rejectedShopee, offer_name: 'reward_conversion_quest' },
        {},
      ]) {
        expect(resolveMemberRejectionFields(row)).toEqual(none);
      }
    });

    it('sends a null shop when there is no name to show', () => {
      expect(
        resolveMemberRejectionFields({ conversion_status: 'rejected' }),
      ).toEqual({ rejection_reason_type: 'other', rejection_brand: null });
    });
  });

  describe('withoutPartnerRejectionNote', () => {
    it('drops the note from a typed row and leaves every other row as the same object', () => {
      const typed = {
        conversion_status: 'rejected',
        affiliate_remarks: KNOWN_INVOLVE_NOTE,
        rejection_reason_type: 'shop_cant_find',
      };
      expect(withoutPartnerRejectionNote(typed)).toEqual({
        conversion_status: 'rejected',
        rejection_reason_type: 'shop_cant_find',
      });
      expect(typed.affiliate_remarks).toBe(KNOWN_INVOLVE_NOTE);

      for (const row of [
        { affiliate_remarks: 'Lipstick', rejection_reason_type: null },
        { affiliate_remarks: 'QXK680118', rejection_reason_type: 'other' },
        { rejection_reason_type: 'other' },
      ]) {
        expect(withoutPartnerRejectionNote(row)).toBe(row);
      }
      expect(withoutPartnerRejectionNote(null)).toBeNull();
    });
  });
});
