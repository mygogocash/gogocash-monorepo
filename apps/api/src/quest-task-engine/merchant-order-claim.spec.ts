import {
  looksLikeMerchantOrderId,
  merchantOrderClaim,
  merchantOrderExistingOwnerFilter,
  resolveMerchantOrderIdentity,
} from './merchant-order-claim';

describe('merchant-order-claim (#3093)', () => {
  it('given Shopee TH checkout|order in adv_sub1 > then claims the order id, not the product name', () => {
    const identity = resolveMerchantOrderIdentity({
      merchant_id: 5031,
      offer_name: 'Shopee TH - CPS',
      adv_sub1: '123456789 | 260224gr68u4u3',
      adv_sub2: 'Wireless earbuds case',
      provider_conversion_id: 'conv-a',
    });

    expect(identity).toMatchObject({
      strategy: 'shopee_adv_sub1',
      normalizedOrderId: '260224gr68u4u3',
      lineItemKey: 'conv-a',
    });
    expect(merchantOrderExistingOwnerFilter(identity!)).toBeNull();
  });

  it('given two Shopee line items on one order > then each gets its own claim', () => {
    const shared = {
      merchant_id: 5031,
      offer_name: 'Shopee TH - CPS',
      adv_sub1: '99 | 260224gr68u4u3',
      adv_sub2: 'Wireless earbuds case',
      source: 'involve',
      provider_account: 'publisher-th',
    };
    const first = merchantOrderClaim({
      ...shared,
      provider_conversion_id: '111',
    });
    const second = merchantOrderClaim({
      ...shared,
      provider_conversion_id: '222',
    });

    expect(first?.claimId).toBeTruthy();
    expect(second?.claimId).toBeTruthy();
    expect(first?.claimId).not.toBe(second?.claimId);
    expect(first?.normalizedOrderId).toBe(second?.normalizedOrderId);
  });

  it('given two customers with the same Shopee product name > then claims do not collide', () => {
    const product = 'Popular phone case';
    const a = merchantOrderClaim({
      merchant_id: 5031,
      offer_name: 'Shopee TH - CPS',
      adv_sub1: '1 | orderAAA111',
      adv_sub2: product,
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '9001',
    });
    const b = merchantOrderClaim({
      merchant_id: 5031,
      offer_name: 'Shopee TH - CPS',
      adv_sub1: '2 | orderBBB222',
      adv_sub2: product,
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '9002',
    });

    expect(a?.claimId).not.toBe(b?.claimId);
  });

  it('given Shopee without a parseable order id > then skips the fence', () => {
    expect(
      resolveMerchantOrderIdentity({
        merchant_id: 5031,
        offer_name: 'Shopee TH - CPS',
        adv_sub2: 'Wireless earbuds case',
        provider_conversion_id: '9001',
      }),
    ).toBeNull();
  });

  it('given Trip.com booking type in adv_sub2 > then uses the booking id field instead', () => {
    const identity = resolveMerchantOrderIdentity({
      merchant_id: 103949,
      offer_name: 'Trip.com - CPS',
      adv_sub1: 'TB1234567890',
      adv_sub2: 'FlightInternate',
      provider_conversion_id: '782778421',
    });

    expect(identity).toMatchObject({
      strategy: 'trip_booking',
      normalizedOrderId: 'TB1234567890',
      lineItemKey: null,
    });
    expect(merchantOrderExistingOwnerFilter(identity!)).toEqual({
      merchant_id: 103949,
      $or: expect.arrayContaining([{ adv_sub1: 'TB1234567890' }]),
    });
  });

  it('given Trip.com with only a booking type label > then skips the fence', () => {
    expect(
      resolveMerchantOrderIdentity({
        merchant_id: 103949,
        offer_name: 'Trip.com - CPS',
        adv_sub2: 'HotelInternate',
        provider_conversion_id: '1',
      }),
    ).toBeNull();
  });

  it('given an ordinary merchant with a real adv_sub2 order id > then fences on adv_sub2', () => {
    const claim = merchantOrderClaim({
      merchant_id: 77,
      offer_name: 'Banana IT',
      adv_sub2: 'order-9',
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: 'admin-order:abc',
    });

    expect(claim).toMatchObject({
      strategy: 'adv_sub2',
      normalizedOrderId: 'order-9',
      lineItemKey: null,
    });
    expect(claim?.claimId.startsWith('merchant-order:v2:')).toBe(true);
  });

  it('given an ordinary merchant whose adv_sub2 looks like a product title > then skips the fence', () => {
    expect(
      resolveMerchantOrderIdentity({
        merchant_id: 77,
        offer_name: 'Some Shop',
        adv_sub2: 'Wireless earbuds case',
      }),
    ).toBeNull();
  });

  it('rejects Trip booking-type labels as order ids', () => {
    expect(looksLikeMerchantOrderId('FlightInternate')).toBe(false);
    expect(looksLikeMerchantOrderId('TB1234567890')).toBe(true);
  });
});
