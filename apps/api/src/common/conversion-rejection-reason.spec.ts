import {
  classifyRejectionReason,
  formatRejectionNotice,
  isConversionRejectionReasonType,
  partnerNoteKey,
  rejectionReasonLabel,
  resolveMemberRejectionFields,
  shouldStampRejectionReasonType,
  CONVERSION_REJECTION_REASON_TYPES,
} from './conversion-rejection-reason';

describe('conversion rejection reason types (#3131)', () => {
  it('lists the six owner-decided types', () => {
    expect(CONVERSION_REJECTION_REASON_TYPES).toEqual([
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
    expect(isConversionRejectionReasonType('unknown')).toBe(false);
  });

  it('normalises partner notes the same way as the #3052 client map', () => {
    expect(partnerNoteKey('  Not  match with Advertiser   Report. ')).toBe(
      'not match with advertiser report',
    );
  });

  it('maps the known Involve note to shop_cant_find', () => {
    expect(
      classifyRejectionReason({
        note: 'Not match with advertiser report',
        status: 'rejected',
      }),
    ).toEqual({
      type: 'shop_cant_find',
      unmapped: false,
      noteKey: 'not match with advertiser report',
    });
  });

  it('uses keyword rules for common partner wording', () => {
    expect(
      classifyRejectionReason({ note: 'Order cancelled by buyer' }).type,
    ).toBe('cancelled_or_returned');
    expect(
      classifyRejectionReason({ note: 'Clicked another link before payment' })
        .type,
    ).toBe('another_link');
    expect(
      classifyRejectionReason({ note: 'SKU not eligible for commission' }).type,
    ).toBe('item_no_earn');
    expect(classifyRejectionReason({ note: 'Duplicate conversion' }).type).toBe(
      'repeat',
    );
  });

  it('marks unknown non-empty notes as unmapped other', () => {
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

  it('falls back from cancelled/reversed status when the note is empty', () => {
    expect(
      classifyRejectionReason({ note: '', status: 'cancelled' }),
    ).toEqual({
      type: 'cancelled_or_returned',
      unmapped: false,
      noteKey: '',
    });
    expect(classifyRejectionReason({ note: '  ', status: 'reversed' }).type).toBe(
      'cancelled_or_returned',
    );
    expect(classifyRejectionReason({ note: '', status: 'rejected' })).toEqual({
      type: 'other',
      unmapped: false,
      noteKey: '',
    });
  });

  it('honours admin overrides over the built-in map', () => {
    expect(
      classifyRejectionReason({
        note: 'Not match with advertiser report',
        overrides: {
          'not match with advertiser report': 'another_link',
        },
      }).type,
    ).toBe('another_link');
  });

  it('stamps only on ended/rejected statuses', () => {
    expect(shouldStampRejectionReasonType('rejected')).toBe(true);
    expect(shouldStampRejectionReasonType('cancelled')).toBe(true);
    expect(shouldStampRejectionReasonType('pending')).toBe(false);
    expect(shouldStampRejectionReasonType('approved')).toBe(false);
  });

  it('renders Brand notice: reason in en/th/vi', () => {
    expect(
      formatRejectionNotice({
        brand: 'Shopee TH - CPS',
        type: 'shop_cant_find',
        locale: 'en',
      }),
    ).toBe('Shopee TH notice: The shop could not find this order');
    expect(
      formatRejectionNotice({
        brand: 'Shopee',
        type: 'shop_cant_find',
        locale: 'th',
      }),
    ).toBe('Shopee แจ้งเตือน: ร้านค้าไม่พบคำสั่งซื้อนี้');
    expect(
      formatRejectionNotice({
        brand: 'Shopee',
        type: 'cancelled_or_returned',
        locale: 'vi',
      }),
    ).toBe('Shopee thông báo: Đơn hàng đã bị hủy hoặc trả lại');
  });

  it('exposes a label for every type in every shipped locale', () => {
    for (const locale of ['en', 'th', 'vi'] as const) {
      for (const type of CONVERSION_REJECTION_REASON_TYPES) {
        expect(rejectionReasonLabel(type, locale).length).toBeGreaterThan(0);
      }
    }
  });

  it('resolveMemberRejectionFields prefers a stored type and skips non-rejects', () => {
    expect(
      resolveMemberRejectionFields({
        status: 'pending',
        note: 'Not match with advertiser report',
        brand: 'Shopee',
      }),
    ).toEqual({ rejection_reason_type: null, rejection_notice: null });

    const resolved = resolveMemberRejectionFields({
      status: 'rejected',
      note: 'something unknown',
      brand: 'Lazada',
      storedType: 'repeat',
      locale: 'en',
    });
    expect(resolved.rejection_reason_type).toBe('repeat');
    expect(resolved.rejection_notice).toBe('Lazada notice: Repeat order');
  });
});
