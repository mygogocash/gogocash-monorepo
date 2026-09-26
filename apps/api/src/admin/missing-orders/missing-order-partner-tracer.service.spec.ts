import { Types } from 'mongoose';

import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';

const USER_ID = new Types.ObjectId('507f1f77bcf86cd799439011');
const CLAIM_OFFER_ID = new Types.ObjectId('507f1f77bcf86cd799439012');
const BRAND_ID = new Types.ObjectId('507f1f77bcf86cd799439099');

const SHOPEE_CPS = {
  _id: CLAIM_OFFER_ID,
  offer_id: 5031,
  source: 'involve',
  offer_name: 'Shopee TH - CPS',
  offer_name_display: 'Shopee',
};
const SHOPEE_KOL = {
  _id: new Types.ObjectId(),
  offer_id: 5030,
  source: 'involve',
  offer_name: 'Shopee TH (KOL) - CPS',
  offer_name_display: 'Shopee TH (KOL) - CPS',
};
const LAZADA = {
  _id: new Types.ObjectId(),
  offer_id: 800,
  source: 'involve',
  offer_name: 'Lazada TH - CPS',
  offer_name_display: 'Lazada',
};

function chain(result: unknown) {
  const query: Record<string, jest.Mock> = {};
  for (const method of ['select', 'lean']) {
    query[method] = jest.fn().mockReturnValue(query);
  }
  query.exec = jest.fn().mockResolvedValue(result);
  return query;
}

function makeTracer({
  claimOffer = SHOPEE_CPS as Record<string, unknown> | null,
  offers = [SHOPEE_CPS, SHOPEE_KOL, LAZADA] as Record<string, unknown>[],
  deeplinks = [] as Record<string, unknown>[],
  activations = [] as Record<string, unknown>[],
} = {}) {
  const offerModel = {
    findById: jest.fn().mockReturnValue(chain(claimOffer)),
    find: jest.fn().mockReturnValue(chain(offers)),
  };
  const deeplinkModel = { find: jest.fn().mockReturnValue(chain(deeplinks)) };
  const activationModel = {
    find: jest.fn().mockReturnValue(chain(activations)),
  };
  const tracer = new MissingOrderPartnerTracer(
    offerModel as never,
    deeplinkModel as never,
    activationModel as never,
  );
  return { tracer, offerModel, deeplinkModel, activationModel };
}

const CLAIM = {
  user_id: USER_ID,
  offer_id: CLAIM_OFFER_ID,
  purchase_date: new Date('2026-09-18T00:00:00.000Z'),
};

describe('MissingOrderPartnerTracer.traceClaim', () => {
  it('given Shopee taps on two programmes and a Lazada tap > then keeps only Shopee and names the last tap', async () => {
    const { tracer, deeplinkModel } = makeTracer({
      deeplinks: [
        {
          source: 'involve',
          offer_id: 5031,
          click_date: [new Date('2026-09-18T07:03:00.000Z')],
        },
        {
          source: 'involve',
          offer_id: 5030,
          click_date: [new Date('2026-09-17T13:41:00.000Z')],
        },
        {
          source: 'involve',
          offer_id: 800,
          click_date: [new Date('2026-09-18T09:00:00.000Z')],
        },
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(deeplinkModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: USER_ID }),
    );
    expect(result).toMatchObject({
      found: true,
      partner: 'Involve Asia',
      programme: 'Shopee TH - CPS',
      providerOfferId: 5031,
      lastTapAt: '2026-09-18T07:03:00.000Z',
      tapCount: 2,
    });
    expect(result.programmeTaps.map((tap) => tap.programme)).toEqual([
      'Shopee TH (KOL) - CPS',
      'Shopee TH - CPS',
    ]);
  });

  it('given a link tapped over several months > then only taps inside the window up to the purchase day count', async () => {
    const { tracer } = makeTracer({
      deeplinks: [
        {
          source: 'involve',
          offer_id: 5031,
          click_date: [
            new Date('2026-06-01T02:00:00.000Z'),
            new Date('2026-09-10T02:00:00.000Z'),
            new Date('2026-09-20T02:00:00.000Z'),
          ],
        },
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result.tapCount).toBe(1);
    expect(result.lastTapAt).toBe('2026-09-10T02:00:00.000Z');
  });

  it('given a manual Shopee activation > then resolves the manual offer and its partner offer id', async () => {
    const manual = {
      _id: new Types.ObjectId(),
      offer_id: 900001,
      source: 'manual',
      provider_offer_id: 5031,
      offer_name: 'Shopee TH - CPS',
      offer_name_display: 'Shopee',
    };
    const { tracer } = makeTracer({
      offers: [manual],
      activations: [
        {
          offer_id: 900001,
          catalog_offer_id: 900001,
          catalog_offer_source: 'manual',
          createdAt: new Date('2026-09-18T05:00:00.000Z'),
        },
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: true,
      partner: 'Involve Asia',
      partnerSource: 'manual',
      providerOfferId: 5031,
      tapCount: 1,
    });
  });

  it('given a differently named programme under the same brand > then counts it as the same shop', async () => {
    const branded = { ...SHOPEE_CPS, brand_id: BRAND_ID };
    const sibling = {
      ...LAZADA,
      offer_name: 'Mall partner - CPS',
      offer_name_display: 'Mall partner',
      brand_id: BRAND_ID,
    };
    const { tracer } = makeTracer({
      claimOffer: branded,
      offers: [branded, sibling],
      deeplinks: [
        {
          source: 'involve',
          offer_id: 800,
          click_date: [new Date('2026-09-18T09:00:00.000Z')],
        },
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: true,
      programme: 'Mall partner - CPS',
    });
  });

  it('given a claim without a purchase date > then skips the tap lookup and uses the picked programme', async () => {
    const { tracer, deeplinkModel } = makeTracer();

    const result = await tracer.traceClaim({ ...CLAIM, purchase_date: null });

    expect(result).toMatchObject({
      found: false,
      partnerFrom: 'customer_pick',
      programme: 'Shopee TH - CPS',
    });
    expect(deeplinkModel.find).not.toHaveBeenCalled();
  });

  it('given no tap before the purchase > then fills partner and programme from the programme the customer picked', async () => {
    const { tracer } = makeTracer();

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: false,
      partnerFrom: 'customer_pick',
      partner: 'Involve Asia',
      programme: 'Shopee TH - CPS',
      providerOfferId: 5031,
      tapCount: 0,
    });
  });

  it('given no tap and the picked programme no longer exists > then falls back to what the claim saved about it', async () => {
    const { tracer } = makeTracer({ claimOffer: null });

    const result = await tracer.traceClaim({
      ...CLAIM,
      offer_snapshot: {
        source: 'involve',
        provider_offer_id: 5031,
        name: 'Shopee',
      },
    });

    expect(result).toMatchObject({
      found: false,
      partnerFrom: 'customer_pick',
      partner: 'Involve Asia',
      programme: 'Shopee',
      providerOfferId: 5031,
    });
  });
});
