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
  it('lists the seven owner-decided types (shop_decided added 12 Nov 2026, #5455)', () => {
    expect([...CONVERSION_REJECTION_REASON_TYPES]).toEqual([
      'cancelled_or_returned',
      'another_link',
      'item_no_earn',
      'shop_cant_find',
      'repeat',
      'shop_decided',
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

  it('keys notes on the first line only before newline, dropping product lines (#5455)', () => {
    expect(
      partnerNoteKey('Not match with advertiser report\r\nEnsure Gold 850g'),
    ).toBe('not match with advertiser report');
    expect(partnerNoteKey('Order cancelled\r\n')).toBe('order cancelled');
    expect(partnerNoteKey('Not attributed to IA\r\nCHOKCHAI MILK')).toBe(
      'not attributed to ia',
    );
    expect(
      partnerNoteKey(
        'Tracked in the system - CVS ID: 697492517\r\nEnsure Gold...',
      ),
    ).toBe('tracked in the system - cvs id: 697492517');
    expect(partnerNoteKey('Order cancelled\nProduct line')).toBe(
      'order cancelled',
    );
  });

  it('strips repeated trailing dots in linear time without ReDoS backtracking', () => {
    const startedAt = Date.now();
    const result = partnerNoteKey(`reason ${'.'.repeat(60_000)}`);
    expect(result).toBe('reason');
    expect(Date.now() - startedAt).toBeLessThan(250);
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

    it.each([
      [
        'Not match with advertiser report\r\nEnsure Gold 850g',
        'shop_cant_find',
        'not match with advertiser report',
      ],
      ['Order cancelled\r\n', 'cancelled_or_returned', 'order cancelled'],
      [
        'Not attributed to IA\r\nCHOKCHAI MILK',
        'another_link',
        'not attributed to ia',
      ],
      [
        'not attributed to ia chochchai milk',
        'another_link',
        'not attributed to ia chochchai milk',
      ],
      [
        'Tracked in the system - CVS ID: 697492517\r\nEnsure Gold...',
        'repeat',
        'tracked in the system - cvs id: 697492517',
      ],
      [
        'tracked in the system meyarn',
        'repeat',
        'tracked in the system meyarn',
      ],
      [
        'buyer refunds/order risks/antispam/penalty appeal failed',
        'cancelled_or_returned',
        'buyer refunds/order risks/antispam/penalty appeal failed',
      ],
      [
        'did not meet the criteria',
        'item_no_earn',
        'did not meet the criteria',
      ],
    ] as const)(
      'sorts Involve note "%s" into %s (#5455)',
      (note, type, noteKey) => {
        expect(classifyRejectionReason({ note, status: 'rejected' })).toEqual({
          type,
          unmapped: false,
          noteKey,
        });
      },
    );

    it('sorts the partner fraud notes as shop_decided (#5455, owner wording B, 12 Nov 2026)', () => {
      expect(
        classifyRejectionReason({
          note: 'Tagged as fraud\r\n',
          status: 'rejected',
        }),
      ).toEqual({
        type: 'shop_decided',
        unmapped: false,
        noteKey: 'tagged as fraud',
      });
      expect(
        classifyRejectionReason({
          note: 'Due to fraudulent activity detected\r\n',
          status: 'rejected',
        }),
      ).toEqual({
        type: 'shop_decided',
        unmapped: false,
        noteKey: 'due to fraudulent activity detected',
      });
      // A note that also says cancelled keeps the cancelled reason.
      expect(
        classifyRejectionReason({
          note: 'Order cancelled/fraud',
          status: 'rejected',
        }).type,
      ).toBe('cancelled_or_returned');
    });

    it('keeps product-only Involve notes as unmapped other (#5455)', () => {
      expect(
        classifyRejectionReason({
          note: "Lotus's Milk",
          status: 'rejected',
        }),
      ).toEqual({
        type: 'other',
        unmapped: true,
        noteKey: "lotus's milk",
      });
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
      ).toEqual({
        type: 'shop_decided',
        unmapped: false,
        noteKey: 'fraudulent',
      });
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

    it('never takes a type from an inherited property name such as constructor', () => {
      expect(
        classifyRejectionReason({ note: 'constructor', status: 'rejected' }),
      ).toEqual({ type: 'other', unmapped: true, noteKey: 'constructor' });
      expect(
        classifyRejectionReason({ note: '__proto__', status: 'rejected' }),
      ).toEqual({ type: 'other', unmapped: true, noteKey: '__proto__' });
      expect(classifyRejectionReason({ status: 'constructor' })).toEqual({
        type: 'other',
        unmapped: false,
        noteKey: '',
      });
      expect(
        classifyRejectionReason({
          status: 'rejected',
          source: 'optimise',
          raw: { status: 'constructor', rejectionCode: 'constructor' },
        }).type,
      ).toBe('other');
    });

    describe('Optimise and AccessTrade (#3131 S1)', () => {
      const optimise = (raw: Record<string, unknown>, note = '') =>
        classifyRejectionReason({
          note,
          status: 'rejected',
          source: 'optimise',
          raw,
        });

      it.each([
        [202, 'cancelled_or_returned'],
        [205, 'cancelled_or_returned'],
        [320, 'cancelled_or_returned'],
        [321, 'cancelled_or_returned'],
        [204, 'another_link'],
        [208, 'another_link'],
        [310, 'another_link'],
        [216, 'shop_cant_find'],
        [313, 'shop_cant_find'],
        [234, 'item_no_earn'],
        [331, 'item_no_earn'],
        [226, 'repeat'],
        [350, 'repeat'],
      ] as const)(
        'types Optimise rejection code %s as %s and queues nothing',
        (code, type) => {
          expect(optimise({ status: 'rejected', rejectionCode: code })).toEqual(
            { type, unmapped: false, noteKey: '' },
          );
        },
      );

      it('reads the code as a number or a three-digit string, and nothing else', () => {
        expect(optimise({ rejectionCode: '320' }).type).toBe(
          'cancelled_or_returned',
        );
        expect(optimise({ rejectionCode: ' 321 ' }).type).toBe(
          'cancelled_or_returned',
        );
        for (const rejectionCode of [
          '32O',
          320.5,
          '3200',
          '',
          null,
          { code: 320 },
        ]) {
          expect(optimise({ rejectionCode })).toEqual({
            type: 'other',
            unmapped: false,
            noteKey: '',
          });
        }
      });

      it('lets the code beat the wording rules, and a team mapping beat the code', () => {
        expect(
          optimise({ rejectionCode: 320 }, 'Duplicate conversion'),
        ).toEqual({
          type: 'cancelled_or_returned',
          unmapped: false,
          noteKey: 'duplicate conversion',
        });
        expect(
          classifyRejectionReason({
            note: 'Duplicate conversion',
            status: 'rejected',
            source: 'optimise',
            raw: { rejectionCode: 320 },
            overrides: { 'duplicate conversion': 'item_no_earn' },
          }).type,
        ).toBe('item_no_earn');
      });

      it('PIN: sorts a code that names no type (fraud, test order) by its note, then its status', () => {
        expect(
          optimise({ rejectionCode: 340 }, 'Brand-new partner wording'),
        ).toEqual({
          type: 'other',
          unmapped: true,
          noteKey: 'brand-new partner wording',
        });
        expect(
          optimise({ rejectionCode: 323 }, 'Order returned by buyer').type,
        ).toBe('cancelled_or_returned');
        expect(optimise({ status: 'rejected', rejectionCode: 340 })).toEqual({
          type: 'other',
          unmapped: false,
          noteKey: '',
        });
      });

      it('PIN: reads a rejection code from Optimise only', () => {
        for (const source of ['accesstrade', 'involve', undefined]) {
          expect(
            classifyRejectionReason({
              status: 'rejected',
              source,
              raw: { rejectionCode: 320 },
            }).type,
          ).toBe('other');
        }
      });

      it("falls back on the partner's own cancel word when there is no note or code", () => {
        expect(optimise({ status: ' Cancelled ' }).type).toBe(
          'cancelled_or_returned',
        );
        expect(optimise({ conversion_status: 'cancelled' }).type).toBe(
          'cancelled_or_returned',
        );
        expect(
          classifyRejectionReason({
            status: 'rejected',
            source: 'accesstrade',
            raw: { status: 'cancel' },
          }),
        ).toEqual({
          type: 'cancelled_or_returned',
          unmapped: false,
          noteKey: '',
        });
        for (const word of ['rejected', 'declined']) {
          expect(optimise({ status: word }).type).toBe('other');
        }
        for (const word of ['rejected', 'REJECTED', 'failed', '2']) {
          expect(
            classifyRejectionReason({
              status: 'rejected',
              source: 'accesstrade',
              raw: { status: word },
            }).type,
          ).toBe('other');
        }
        // A note still sorts first, as for every partner.
        expect(
          optimise({ status: 'cancelled' }, 'SKU not eligible for commission')
            .type,
        ).toBe('item_no_earn');
      });

      it('reads a status word only for Optimise and AccessTrade, so an Involve or Impact order with a cancel word gets the generic type', () => {
        // The stored status is rejected, which STATUS_FALLBACK_TYPES does not
        // name, so the generic fallback gives other for each source here.
        for (const source of ['involve', 'impact', undefined]) {
          expect(
            classifyRejectionReason({
              status: 'rejected',
              source,
              raw: { status: 'cancel', conversion_status: 'cancelled' },
            }),
          ).toEqual({ type: 'other', unmapped: false, noteKey: '' });
        }
      });

      it('reads raw.status before raw.conversion_status when the two disagree, so the word it names decides the type', () => {
        // raw.status is set, so its word 'rejected' is read and names no type.
        // Reading conversion_status first would give cancelled_or_returned.
        expect(
          optimise({ status: 'rejected', conversion_status: 'cancelled' }),
        ).toEqual({ type: 'other', unmapped: false, noteKey: '' });
      });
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
