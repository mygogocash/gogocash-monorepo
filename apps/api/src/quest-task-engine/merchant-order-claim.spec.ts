import { createHash } from 'node:crypto';

import {
  looksLikeMerchantOrderId,
  merchantOrderAdvSubFields,
  merchantOrderClaim,
  merchantOrderExistingOwnerFilter,
  resolveMerchantOrderIdentity,
} from './merchant-order-claim';

/**
 * #3093 — the merchant-order fence read `adv_sub2` as the order number for
 * every network. For Shopee TH that field is the product name and for Trip.com
 * it is the booking type, so different orders looked like one order and only
 * the first approval was paid. Each block below checks both directions: two
 * different orders never share a claim, and one real order still does.
 */
describe('merchant-order claim (#3093)', () => {
  const shopee = {
    source: 'involve',
    provider_account: 'publisher-th',
    merchant_id: 5031,
    offer_name: 'Shopee TH - CPS',
  };
  const trip = {
    source: 'involve',
    provider_account: 'publisher-th',
    merchant_id: 103949,
    offer_name: 'Trip.com - CPS',
  };

  describe('Shopee', () => {
    it('given two customers buying the same product > then their orders do not share a claim', () => {
      const first = merchantOrderClaim({
        ...shopee,
        provider_conversion_id: '742855124',
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Popular phone case',
      });
      const second = merchantOrderClaim({
        ...shopee,
        provider_conversion_id: '755367943',
        adv_sub1: '11100002 | 260301KX11B2C9',
        adv_sub2: 'Popular phone case',
      });

      expect(first?.normalizedOrderId).toBe('260224GR68U4U3');
      expect(second?.normalizedOrderId).toBe('260301KX11B2C9');
      expect(first?.claimId).not.toBe(second?.claimId);
    });

    it('given two lines of the same product in one order > then each line gets its own claim', () => {
      const line = {
        ...shopee,
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Wireless earbuds case',
      };
      const first = merchantOrderClaim({
        ...line,
        provider_conversion_id: '648991058',
      });
      const second = merchantOrderClaim({
        ...line,
        provider_conversion_id: '648991059',
      });

      expect(first?.normalizedOrderId).toBe(second?.normalizedOrderId);
      expect(first?.claimId).not.toBe(second?.claimId);
    });

    it('given the same order line under a second provider identity > then both resolve to one claim, so the second cannot pay', () => {
      const line = {
        ...shopee,
        provider_conversion_id: '648991058',
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Wireless earbuds case',
      };
      const original = merchantOrderClaim(line);
      const repeat = merchantOrderClaim({
        ...line,
        provider_account: 'default',
      });

      expect(repeat?.claimId).toBe(original?.claimId);
      expect(repeat?.canonicalIdentity).not.toBe(original?.canonicalIdentity);
    });

    it('given a replay of the same order line > then it resolves to the identical claim and owner', () => {
      const line = {
        ...shopee,
        provider_conversion_id: '648991058',
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Wireless earbuds case',
      };

      expect(merchantOrderClaim({ ...line })).toEqual(merchantOrderClaim(line));
    });

    it('given a Shopee row with no checkout|order pair and a product name > then the fence is skipped', () => {
      expect(
        merchantOrderClaim({
          ...shopee,
          provider_conversion_id: '763456643',
          adv_sub2: 'Wireless earbuds case',
        }),
      ).toBeNull();
    });

    it('given a Shopee row whose adv_sub2 is a real order id (a manual entry) > then it keeps the pre-#3093 order claim', () => {
      const manual = merchantOrderClaim({
        ...shopee,
        provider_account: 'default',
        provider_conversion_id: 'admin-order:abc',
        adv_sub2: '260224GR68U4U3',
      });

      expect(manual).toMatchObject({
        strategy: 'adv_sub2',
        normalizedOrderId: '260224GR68U4U3',
        lineItemKey: null,
      });
      expect(manual?.claimId).toBe(
        `merchant-order:v1:${createHash('sha256')
          .update('v1\u00005031\u0000260224GR68U4U3')
          .digest('hex')}`,
      );
    });

    it('resolves the order id from the second part of adv_sub1 and never scans for a pre-claim owner', () => {
      const identity = resolveMerchantOrderIdentity({
        ...shopee,
        provider_conversion_id: '648991058',
        adv_sub1: ' 11100001|260224GR68U4U3 ',
        adv_sub2: 'Wireless earbuds case',
      });

      expect(identity).toEqual({
        merchantId: 5031,
        normalizedOrderId: '260224GR68U4U3',
        lineItemKey: '648991058',
        strategy: 'shopee_adv_sub1',
      });
      // Siblings share the order id; a row scan on it would block them.
      expect(merchantOrderExistingOwnerFilter(identity!)).toBeNull();
    });

    it('does not guess when adv_sub1 has more than one pipe', () => {
      expect(
        resolveMerchantOrderIdentity({
          ...shopee,
          provider_conversion_id: '648991058',
          adv_sub1: '1|260224GR68U4U3|x',
          adv_sub2: 'Wireless earbuds case',
        }),
      ).toBeNull();
    });
  });

  describe('Trip.com', () => {
    it('given two bookings of the same type > then they do not share a claim', () => {
      const first = merchantOrderClaim({
        ...trip,
        provider_conversion_id: '782778421',
        adv_sub1: '1128471234567',
        adv_sub2: 'FlightInternate',
      });
      const second = merchantOrderClaim({
        ...trip,
        provider_conversion_id: '782778422',
        adv_sub1: '1128479876543',
        adv_sub2: 'FlightInternate',
      });

      expect(first?.normalizedOrderId).toBe('1128471234567');
      expect(first?.claimId).not.toBe(second?.claimId);
    });

    it('given one booking from a partner record and a manual entry > then both resolve to one claim', () => {
      const partner = merchantOrderClaim({
        ...trip,
        provider_conversion_id: '782778421',
        adv_sub1: '1128471234567',
        adv_sub2: 'HotelInternate',
      });
      const manual = merchantOrderClaim({
        ...trip,
        provider_account: 'default',
        provider_conversion_id: 'admin-order:def',
        adv_sub2: '1128471234567',
      });

      expect(manual?.claimId).toBe(partner?.claimId);
      expect(manual?.canonicalIdentity).not.toBe(partner?.canonicalIdentity);
    });

    it('given only a booking type label > then the fence is skipped', () => {
      for (const label of ['FlightInternate', 'HotelInternate', 'Activity']) {
        expect(
          merchantOrderClaim({
            ...trip,
            provider_conversion_id: '782778421',
            adv_sub2: label,
          }),
        ).toBeNull();
      }
    });

    it('finds the booking id in a later adv_sub field and scans every adv_sub field for a pre-claim owner', () => {
      const identity = resolveMerchantOrderIdentity({
        ...trip,
        provider_conversion_id: '782778421',
        adv_sub2: 'Bundle',
        adv_sub3: '1128471234567',
      });

      expect(identity).toEqual({
        merchantId: 103949,
        normalizedOrderId: '1128471234567',
        lineItemKey: null,
        strategy: 'trip_booking',
      });
      expect(merchantOrderExistingOwnerFilter(identity!)).toEqual({
        merchant_id: 103949,
        $or: [
          { adv_sub1: '1128471234567' },
          { adv_sub2: '1128471234567' },
          { adv_sub3: '1128471234567' },
          { adv_sub4: '1128471234567' },
          { adv_sub5: '1128471234567' },
        ],
      });
    });

    it('matches exact Trip.com token or URL hostname without treating lookalike domains as Trip.com', () => {
      const urlMatched = resolveMerchantOrderIdentity({
        ...trip,
        offer_name: 'https://www.trip.com/hotels',
        provider_conversion_id: '782778421',
        adv_sub1: '1128471234567',
        adv_sub2: 'FlightInternate',
      });
      expect(urlMatched?.strategy).toBe('trip_booking');

      for (const lookalike of [
        'evil-trip.com - CPS',
        'https://trip.com.evil.example',
      ]) {
        const spoofed = resolveMerchantOrderIdentity({
          ...trip,
          offer_name: lookalike,
          provider_conversion_id: '782778421',
          adv_sub1: '1128471234567',
          adv_sub2: 'FlightInternate',
        });
        expect(spoofed?.strategy).not.toBe('trip_booking');
      }
    });
  });

  describe('line-item programmes (#3093)', () => {
    // Synthetic values only: no real order number, product or member.
    const lotusLine = {
      offer_name: "Lotus's TH - CPS",
      merchant_id: 103606,
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '880000001',
      conversion_id: 880000001,
      adv_sub1: 'LTTH0000000001',
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
      adv_sub3: '12345678',
      conversion_status: 'approved',
    };
    const siblingLine = {
      ...lotusLine,
      provider_conversion_id: '880000002',
      conversion_id: 880000002,
      adv_sub3: '23456789',
    };

    it("given two lines of one Lotus's order with different products > then each line gets its own v2 claim, keyed on its product", () => {
      const first = merchantOrderClaim(lotusLine);
      const second = merchantOrderClaim(siblingLine);

      expect(first?.claimId).toMatch(/^merchant-order:v2:/);
      expect(second?.claimId).toMatch(/^merchant-order:v2:/);
      expect(first?.claimId).not.toBe(second?.claimId);
      expect(first).toMatchObject({
        strategy: 'adv_sub2_line',
        normalizedOrderId: '123a45b67c890d123456ef7g8901h2',
        lineItemKey: 'product:12345678',
      });
      expect(second).toMatchObject({
        strategy: 'adv_sub2_line',
        normalizedOrderId: '123a45b67c890d123456ef7g8901h2',
        lineItemKey: 'product:23456789',
      });
    });

    it("given a re-issue of one Lotus's line under a new conversion id with the same product > then it gets the same claim", () => {
      const original = merchantOrderClaim(lotusLine);
      const reissue = merchantOrderClaim({
        ...lotusLine,
        provider_conversion_id: '880000003',
        conversion_id: 880000003,
      });

      expect(reissue?.claimId).toBe(original?.claimId);
    });

    it("given a Lotus's line with no product > then its line key is its own conversion id", () => {
      expect(
        merchantOrderClaim({ ...lotusLine, adv_sub3: undefined }),
      ).toMatchObject({
        strategy: 'adv_sub2_line',
        lineItemKey: 'conversion:880000001',
      });
    });

    it('given a numeric adv_sub3 > then it keys the same line as the string of that number', () => {
      const numeric = merchantOrderClaim({ ...lotusLine, adv_sub3: 12345678 });
      const text = merchantOrderClaim({ ...lotusLine, adv_sub3: '12345678' });

      expect(numeric?.lineItemKey).toBe('product:12345678');
      expect(numeric?.claimId).toBe(text?.claimId);
      // The durable (task-v2) path rebuilds the fence subject from these
      // fields; a number must survive as the same product text (#4952).
      expect(merchantOrderAdvSubFields({ adv_sub3: 12345678 })).toEqual({
        adv_sub3: '12345678',
      });
      expect(merchantOrderAdvSubFields({ adv_sub3: '12345678' })).toEqual({
        adv_sub3: '12345678',
      });
    });

    it("given the same Lotus's line under a second provider identity > then it resolves to the same claim, so the second cannot pay", () => {
      const original = merchantOrderClaim(lotusLine);
      const repeat = merchantOrderClaim({
        ...lotusLine,
        provider_account: 'default',
      });

      expect(repeat?.claimId).toBe(original?.claimId);
      expect(repeat?.canonicalIdentity).not.toBe(original?.canonicalIdentity);
    });

    it.each([
      [103606, "Lotus's TH - CPS"],
      [103889, 'Shein SEA - CPS'],
      [103962, 'Big C (TH) - CPS'],
      [103606, 'Thai Grocer - CPS'],
    ])(
      'given merchant %s named %s with an order-shaped adv_sub2 > then the claim is keyed on the line',
      (merchantId, offerName) => {
        expect(
          resolveMerchantOrderIdentity({
            ...lotusLine,
            merchant_id: merchantId,
            offer_name: offerName,
          }),
        ).toEqual({
          merchantId,
          normalizedOrderId: '123a45b67c890d123456ef7g8901h2',
          lineItemKey: 'product:12345678',
          strategy: 'adv_sub2_line',
        });
      },
    );

    it.each([
      [103664, 'HomePro TH - CPS'],
      [103941, 'Supersports TH - CPS'],
      [999001, 'Lotus Cars - CPS'],
      [999002, "Lotus's MY - CPS"],
    ])(
      'given merchant %s named %s with an order-shaped adv_sub2 > then the claim stays on the whole order',
      (merchantId, offerName) => {
        expect(
          resolveMerchantOrderIdentity({
            ...lotusLine,
            merchant_id: merchantId,
            offer_name: offerName,
          }),
        ).toEqual({
          merchantId,
          normalizedOrderId: '123a45b67c890d123456ef7g8901h2',
          lineItemKey: null,
          strategy: 'adv_sub2',
        });
      },
    );

    it("given a Lotus's row whose adv_sub2 is a product name > then the fence is skipped", () => {
      expect(
        merchantOrderClaim({ ...lotusLine, adv_sub2: 'Fresh milk 2L' }),
      ).toBeNull();
    });

    it("given a Lotus's line > then the existing-owner filter looks for a manual admin row of the same order", () => {
      const identity = resolveMerchantOrderIdentity(lotusLine);

      expect(identity).not.toBeNull();
      expect(merchantOrderExistingOwnerFilter(identity!)).toEqual({
        merchant_id: 103606,
        adv_sub2: '123a45b67c890d123456ef7g8901h2',
        provider_conversion_id: { $regex: '^admin-order:' },
      });
    });

    it('given a Shopee line > then the existing-owner filter stays null, so siblings never block each other', () => {
      const identity = resolveMerchantOrderIdentity({
        ...shopee,
        provider_conversion_id: '648991058',
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Wireless earbuds case',
      });

      expect(identity?.lineItemKey).not.toBeNull();
      expect(merchantOrderExistingOwnerFilter(identity!)).toBeNull();
    });
  });

  describe('other merchants', () => {
    it('keeps the pre-#3093 claim id for a real adv_sub2 order, so existing claims still fence', () => {
      const claim = merchantOrderClaim({
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: '9001',
        merchant_id: 77,
        offer_name: 'Lazada TH - CPS',
        adv_sub2: '　order-9　',
      });

      expect(claim).toMatchObject({
        strategy: 'adv_sub2',
        normalizedOrderId: 'order-9',
        lineItemKey: null,
      });
      expect(claim?.claimId).toBe(
        `merchant-order:v1:${createHash('sha256')
          .update('v1\u000077\u0000order-9')
          .digest('hex')}`,
      );
      expect(merchantOrderExistingOwnerFilter(claim!)).toEqual({
        merchant_id: 77,
        adv_sub2: 'order-9',
      });
    });

    it('skips the fence when adv_sub2 reads as a product title rather than an order number', () => {
      expect(
        merchantOrderClaim({
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: '9001',
          merchant_id: 77,
          offer_name: 'Some Shop',
          adv_sub2: 'Wireless earbuds case',
        }),
      ).toBeNull();
    });

    it('still excludes synthetic rewards', () => {
      expect(
        merchantOrderClaim({
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: '9001',
          merchant_id: 77,
          offer_name: 'Some Shop',
          adv_sub2: 'order-9',
          quest_synthetic_reward: true,
        }),
      ).toBeNull();
    });
  });

  it('treats only order-shaped tokens as order numbers', () => {
    for (const value of ['260224GR68U4U3', '1128471234567', 'order-9']) {
      expect(looksLikeMerchantOrderId(value)).toBe(true);
    }
    for (const value of [
      'Wireless earbuds case',
      'FlightInternate',
      'TH',
      '123',
      '2026-07-17',
      '2026-07-17T01:00:00Z',
      'user_id:68bf99fed9667685c1637607',
      '11100001 | 260224GR68U4U3',
      'x'.repeat(64) + '1',
    ]) {
      expect(looksLikeMerchantOrderId(value)).toBe(false);
    }
  });
});
