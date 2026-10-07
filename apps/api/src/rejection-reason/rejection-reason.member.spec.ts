import { attachRejectionMemberFields } from './rejection-reason.member';

describe('attachRejectionMemberFields (#3131)', () => {
  const rejectedShopee = {
    conversion_status: 'rejected',
    affiliate_remarks: 'Not match with advertiser report',
    offer_name_display: 'Shopee',
    offer_name: 'Shopee TH - CPS',
  };

  it('adds rejection_reason_type and a Brand notice line in English', () => {
    const row = attachRejectionMemberFields(rejectedShopee, 'en');
    expect(row.rejection_reason_type).toBe('shop_cant_find');
    expect(row.rejection_notice).toBe(
      "Shopee notice: shop can't find the order",
    );
  });

  it('localises the notice for Thai and Vietnamese', () => {
    expect(
      attachRejectionMemberFields(rejectedShopee, 'th').rejection_notice,
    ).toBe('Shopee แจ้ง: ร้านค้าไม่พบคำสั่งซื้อ');
    expect(
      attachRejectionMemberFields(rejectedShopee, 'vi').rejection_notice,
    ).toBe('Shopee thông báo: cửa hàng không tìm thấy đơn');
  });

  it('prefers a stamped type over re-classifying the note', () => {
    const row = attachRejectionMemberFields(
      {
        ...rejectedShopee,
        rejection_reason_type: 'cancelled_or_returned',
      },
      'en',
    );
    expect(row.rejection_reason_type).toBe('cancelled_or_returned');
    expect(row.rejection_notice).toBe('Shopee notice: cancelled or returned');
  });

  it('classifies historical rejected rows that have no stamped type', () => {
    const row = attachRejectionMemberFields(
      {
        conversion_status: 'rejected',
        affiliate_remarks: 'cancelled by buyer',
        offer_name: 'Lazada',
      },
      'en',
    );
    expect(row.rejection_reason_type).toBe('cancelled_or_returned');
    expect(row.rejection_notice).toBe('Lazada notice: cancelled or returned');
  });

  it('leaves pending and approved rows unchanged', () => {
    const pending = {
      conversion_status: 'pending',
      affiliate_remarks: 'Wireless Earbuds',
      offer_name_display: 'Shopee',
    };
    expect(attachRejectionMemberFields(pending, 'en')).toEqual(pending);
  });

  it('treats quarantined + rejected original as a rejection', () => {
    const row = attachRejectionMemberFields(
      {
        conversion_status: 'quarantined',
        original_conversion_status: 'declined',
        affiliate_remarks: 'Not match with advertiser report',
        offer_name_display: 'Shopee',
      },
      'en',
    );
    expect(row.rejection_reason_type).toBe('shop_cant_find');
  });
});
