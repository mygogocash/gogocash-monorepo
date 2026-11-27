import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';

import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';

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
  for (const method of [
    'select',
    'sort',
    'limit',
    'maxTimeMS',
    'hint',
    'lean',
  ]) {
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
  failedTaps = [] as Record<string, unknown>[],
  // The oldest row in tracking_taps: before it, nothing was recorded.
  tapLogStart = TAP_LOG_START as Date | null,
} = {}) {
  const offerModel = {
    findById: jest.fn().mockReturnValue(chain(claimOffer)),
    // Resolves offers the way Mongo would: only the ids the tracer asked for,
    // so an id left out of the lookup leaves its tap unmatched.
    find: jest.fn((filter: { offer_id?: { $in?: unknown } }) => {
      const ids = filter?.offer_id?.$in;
      if (!Array.isArray(ids)) {
        throw new Error(`unexpected offer query ${JSON.stringify(filter)}`);
      }
      return chain(offers.filter((offer) => ids.includes(offer.offer_id)));
    }),
  };
  const deeplinkModel = { find: jest.fn().mockReturnValue(chain(deeplinks)) };
  const activationModel = {
    find: jest.fn().mockReturnValue(chain(activations)),
  };
  const trackingTapModel = {
    find: jest.fn().mockReturnValue(chain(failedTaps)),
    findOne: jest
      .fn()
      .mockReturnValue(
        chain(tapLogStart ? { occurred_at: tapLogStart } : null),
      ),
  };
  // #6402 Part 34: the tracer reads through the port. The adapter is the real
  // one, over these same four stand-ins (the tracer never reads a claim, so
  // its claim model is a bare stand-in), so every `find`, `select`, `sort`,
  // `hint` and `maxTimeMS` the tracer sends is still checked below.
  const tracer = new MissingOrderPartnerTracer(
    new MongoMissingOrdersAdapter(
      {} as never,
      offerModel as never,
      undefined,
      undefined,
      undefined,
      deeplinkModel as never,
      activationModel as never,
      trackingTapModel as never,
    ),
  );
  return {
    tracer,
    offerModel,
    deeplinkModel,
    activationModel,
    trackingTapModel,
  };
}

const CLAIM = {
  user_id: USER_ID,
  offer_id: CLAIM_OFFER_ID,
  purchase_date: new Date('2026-09-18T00:00:00.000Z'),
};

/**
 * CLAIM's 30-day window runs 2026-08-18T17:00Z to 2026-09-18T17:00Z. By
 * default the tap log reaches back past it on both counts: its oldest row is
 * older, and "now" is well inside the 90-day retention.
 */
const TAP_LOG_START = new Date('2026-07-01T00:00:00.000Z');
const NOW = Date.parse('2026-09-20T00:00:00.000Z');

let warn: jest.SpyInstance;
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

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
    const { tracer, deeplinkModel, trackingTapModel } = makeTracer();

    const result = await tracer.traceClaim({ ...CLAIM, purchase_date: null });

    expect(result).toMatchObject({
      found: false,
      partnerFrom: 'customer_pick',
      programme: 'Shopee TH - CPS',
    });
    expect(deeplinkModel.find).not.toHaveBeenCalled();
    expect(trackingTapModel.find).not.toHaveBeenCalled();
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

/** #3096 — a customer whose Shop Now failed is not a customer who never tapped. */
describe('MissingOrderPartnerTracer.traceClaim failed taps', () => {
  const failedTap = (overrides: Record<string, unknown> = {}) => ({
    partner: 'involve',
    offer_id: 5031,
    failure_code: 'OFFER_NOT_AVAILABLE',
    occurred_at: new Date('2026-09-17T14:40:00.000Z'),
    ...overrides,
  });

  it('given only a failed Shopee tap the day before the purchase > then found stays false and the claim carries the failed count, time and code', async () => {
    const { tracer, trackingTapModel, offerModel } = makeTracer({
      failedTaps: [failedTap()],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(trackingTapModel.find).toHaveBeenCalledWith({
      user_id: USER_ID,
      result: 'failure',
      occurred_at: {
        $gte: new Date('2026-08-18T17:00:00.000Z'),
        $lt: new Date('2026-09-18T17:00:00.000Z'),
      },
    });
    // The failed tap's offer is resolved even with no successful tap.
    expect(offerModel.find).toHaveBeenCalledWith({
      offer_id: { $in: [5031] },
    });
    expect(result).toMatchObject({
      found: false,
      partnerFrom: 'customer_pick',
      lastTapAt: null,
      tapCount: 0,
      failedTapCount: 1,
      lastFailedTapAt: '2026-09-17T14:40:00.000Z',
      failureCodes: ['OFFER_NOT_AVAILABLE'],
    });
    expect(result).not.toHaveProperty('failedTapCountCapped');
  });

  it('given a failed-tap read > then it is newest first, capped, time-boxed and pinned to the member index', async () => {
    const { tracer, trackingTapModel } = makeTracer({
      failedTaps: [failedTap()],
    });

    await tracer.traceClaim(CLAIM);

    const query = trackingTapModel.find.mock.results[0]?.value as Record<
      string,
      jest.Mock
    >;
    expect(query.sort).toHaveBeenCalledWith({ occurred_at: -1 });
    expect(query.limit).toHaveBeenCalledWith(200);
    expect(query.maxTimeMS).toHaveBeenCalledWith(2_000);
    expect(query.hint).toHaveBeenCalledWith(
      TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
    );
  });

  it('given a member whose failed taps fill the read cap > then the same-shop count is flagged as a lower bound', async () => {
    const otherShop = Array.from({ length: 198 }, (_, index) =>
      failedTap({
        offer_id: 800,
        occurred_at: new Date(Date.UTC(2026, 8, 17, 12, 0, 0) - index * 1_000),
      }),
    );
    const { tracer } = makeTracer({
      failedTaps: [
        failedTap({ occurred_at: new Date('2026-09-17T14:40:00.000Z') }),
        ...otherShop,
        failedTap({ occurred_at: new Date('2026-09-01T03:00:00.000Z') }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: false,
      failedTapCount: 2,
      failedTapCountCapped: true,
      lastFailedTapAt: '2026-09-17T14:40:00.000Z',
    });
  });

  it('given one row fewer than the read cap > then the count is exact and carries no flag', async () => {
    const otherShop = Array.from({ length: 198 }, () =>
      failedTap({ offer_id: 800 }),
    );
    const { tracer } = makeTracer({
      failedTaps: [failedTap(), ...otherShop],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result.failedTapCount).toBe(1);
    expect(result).not.toHaveProperty('failedTapCountCapped');
  });

  it('given failed taps on another shop, outside the window, with no offer or with an offer that no longer resolves > then none of them count', async () => {
    const { tracer } = makeTracer({
      failedTaps: [
        failedTap({ offer_id: 800 }),
        failedTap({ occurred_at: new Date('2026-06-01T02:00:00.000Z') }),
        failedTap({ occurred_at: new Date('2026-09-20T02:00:00.000Z') }),
        failedTap({
          offer_id: undefined,
          failure_code: 'MINT_IDENTITY_INVALID',
        }),
        // A deleted offer, or one whose partner no longer matches its source.
        failedTap({ offer_id: 4242 }),
        failedTap({ partner: 'optimise' }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: false,
      failedTapCount: 0,
      lastFailedTapAt: null,
      failureCodes: [],
    });
  });

  it('given repeated codes and a code that is not a plain token > then lists each code once, newest first, at most three, and never error text', async () => {
    const { tracer } = makeTracer({
      failedTaps: [
        failedTap({
          failure_code: 'PROVIDER_UNAVAILABLE',
          occurred_at: new Date('2026-09-10T01:00:00.000Z'),
        }),
        failedTap({
          failure_code: 'HTTP_502',
          occurred_at: new Date('2026-09-11T01:00:00.000Z'),
        }),
        failedTap({
          failure_code: 'OFFER_NOT_AVAILABLE',
          occurred_at: new Date('2026-09-12T01:00:00.000Z'),
        }),
        failedTap({
          failure_code: 'PROVIDER_RATE_LIMITED',
          occurred_at: new Date('2026-09-13T01:00:00.000Z'),
        }),
        failedTap({
          failure_code: 'OFFER_NOT_AVAILABLE',
          occurred_at: new Date('2026-09-14T01:00:00.000Z'),
        }),
        failedTap({
          failure_code: 'Request failed for https://shopee.co.th/product/1',
          occurred_at: new Date('2026-09-15T01:00:00.000Z'),
        }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result.failedTapCount).toBe(6);
    expect(result.lastFailedTapAt).toBe('2026-09-15T01:00:00.000Z');
    expect(result.failureCodes).toEqual([
      'OFFER_NOT_AVAILABLE',
      'PROVIDER_RATE_LIMITED',
      'HTTP_502',
    ]);
    expect(JSON.stringify(result)).not.toContain('shopee.co.th');
  });

  it('given a Shopee tap and a later failed Shopee tap > then found and the last tap still come from the successful tap only', async () => {
    const { tracer } = makeTracer({
      deeplinks: [
        {
          source: 'involve',
          offer_id: 5031,
          click_date: [new Date('2026-09-18T07:03:00.000Z')],
        },
      ],
      failedTaps: [
        failedTap({ occurred_at: new Date('2026-09-18T09:00:00.000Z') }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: true,
      partnerFrom: 'last_tap',
      lastTapAt: '2026-09-18T07:03:00.000Z',
      tapCount: 1,
      failedTapCount: 1,
      lastFailedTapAt: '2026-09-18T09:00:00.000Z',
    });
  });

  it('given a failed manual-shop tap > then matches it through the manual offer', async () => {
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
      failedTaps: [
        failedTap({
          partner: 'manual',
          offer_id: 900001,
          failure_code: 'OFFER_MANUAL_NO_PROVIDER',
        }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: false,
      failedTapCount: 1,
      failureCodes: ['OFFER_MANUAL_NO_PROVIDER'],
    });
  });

  it('given the failed-tap read fails > then the claim still traces and leaves the failed fields out rather than claiming zero', async () => {
    const { tracer, trackingTapModel } = makeTracer({
      deeplinks: [
        {
          source: 'involve',
          offer_id: 5031,
          click_date: [new Date('2026-09-18T07:03:00.000Z')],
        },
      ],
    });
    const broken = chain([]);
    broken.exec = jest
      .fn()
      .mockRejectedValue(new Error('operation exceeded time limit'));
    trackingTapModel.find.mockReturnValue(broken);

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({ found: true, tapCount: 1 });
    expect(result.failedTapCount).toBeUndefined();
    expect(result.lastFailedTapAt).toBeUndefined();
    expect(result.failureCodes).toBeUndefined();
  });
});

/**
 * #3096 — the tap log only answers for the time it covers: rows expire after
 * 90 days, and nothing exists from before tap recording started. A window that
 * reaches further back can prove a failure but never the absence of one.
 */
describe('MissingOrderPartnerTracer.traceClaim failed-tap coverage', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const WINDOW_FROM = Date.parse('2026-08-18T17:00:00.000Z');
  const failedTap = (overrides: Record<string, unknown> = {}) => ({
    partner: 'involve',
    offer_id: 5031,
    failure_code: 'OFFER_NOT_AVAILABLE',
    occurred_at: new Date('2026-09-17T14:40:00.000Z'),
    ...overrides,
  });
  const expectNotKnown = (result: Record<string, unknown>) => {
    expect(result).not.toHaveProperty('failedTapCount');
    expect(result).not.toHaveProperty('failedTapCountCapped');
    expect(result).not.toHaveProperty('lastFailedTapAt');
    expect(result).not.toHaveProperty('failureCodes');
  };

  it('given a claim window older than the 90-day retention and no failure left > then the failed fields are left out, not zero', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(WINDOW_FROM + 91 * DAY_MS);
    const { tracer } = makeTracer();

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({ found: false, tapCount: 0 });
    expectNotKnown(result as never);
  });

  it('given a window that starts before tap recording did, with one failure after it > then the count is a lower bound', async () => {
    const { tracer } = makeTracer({
      tapLogStart: new Date('2026-09-10T00:00:00.000Z'),
      failedTaps: [failedTap()],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      found: false,
      failedTapCount: 1,
      failedTapCountCapped: true,
      lastFailedTapAt: '2026-09-17T14:40:00.000Z',
      failureCodes: ['OFFER_NOT_AVAILABLE'],
    });
  });

  it('given a window straddling the retention floor with one failure > then the count is a lower bound', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(WINDOW_FROM + 95 * DAY_MS);
    const { tracer } = makeTracer({ failedTaps: [failedTap()] });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      failedTapCount: 1,
      failedTapCountCapped: true,
    });
  });

  it('given a window that starts before tap recording did and no failure > then the failed fields are left out', async () => {
    const { tracer } = makeTracer({
      tapLogStart: new Date('2026-09-10T00:00:00.000Z'),
    });

    const result = await tracer.traceClaim(CLAIM);

    expectNotKnown(result as never);
  });

  it('given a window the tap log fully covers > then the count is exact, as before', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(WINDOW_FROM + 90 * DAY_MS);
    const { tracer, trackingTapModel } = makeTracer({
      tapLogStart: new Date(WINDOW_FROM),
      failedTaps: [failedTap()],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      failedTapCount: 1,
      lastFailedTapAt: '2026-09-17T14:40:00.000Z',
    });
    expect(result).not.toHaveProperty('failedTapCountCapped');
    // The log start is the oldest row of either result, read on the
    // { result, occurred_at } index (#3109: the TTL now keys on expires_at).
    expect(trackingTapModel.findOne).toHaveBeenCalledWith({
      result: { $in: ['success', 'failure'] },
    });
    const query = trackingTapModel.findOne.mock.results[0]?.value as Record<
      string,
      jest.Mock
    >;
    expect(query.sort).toHaveBeenCalledWith({ occurred_at: 1 });
    expect(query.hint).toHaveBeenCalledWith(TRACKING_TAP_RESULT_TIME_INDEX);
    expect(query.maxTimeMS).toHaveBeenCalledWith(2_000);
  });

  it('given a covered window and no failure > then zero is a real zero', async () => {
    const { tracer } = makeTracer();

    const result = await tracer.traceClaim(CLAIM);

    expect(result).toMatchObject({
      failedTapCount: 0,
      lastFailedTapAt: null,
      failureCodes: [],
    });
    expect(result).not.toHaveProperty('failedTapCountCapped');
  });

  it('given an empty tap log > then nothing is known yet, and the next trace reads the start again', async () => {
    const { tracer, trackingTapModel } = makeTracer({ tapLogStart: null });

    expectNotKnown((await tracer.traceClaim(CLAIM)) as never);
    await tracer.traceClaim(CLAIM);

    expect(trackingTapModel.findOne).toHaveBeenCalledTimes(2);
  });

  it('given the tap-log start cannot be read > then a zero is not known and a count is a lower bound', async () => {
    const { tracer, trackingTapModel } = makeTracer();
    const broken = chain(null);
    broken.exec = jest.fn().mockRejectedValue(new Error('not primary'));
    trackingTapModel.findOne.mockReturnValue(broken);

    expectNotKnown((await tracer.traceClaim(CLAIM)) as never);

    trackingTapModel.find.mockReturnValue(chain([failedTap()]));
    expect(await tracer.traceClaim(CLAIM)).toMatchObject({
      failedTapCount: 1,
      failedTapCountCapped: true,
    });
  });

  it('given claims traced together and later > then the tap-log start is read once per process', async () => {
    const { tracer, trackingTapModel } = makeTracer();

    await Promise.all([tracer.traceClaim(CLAIM), tracer.traceClaim(CLAIM)]);
    await tracer.traceClaim(CLAIM);

    expect(trackingTapModel.findOne).toHaveBeenCalledTimes(1);
  });

  it('given a read that filled its cap with no failure on this shop > then the failed fields are left out', async () => {
    const { tracer } = makeTracer({
      failedTaps: Array.from({ length: 200 }, () =>
        failedTap({ offer_id: 800 }),
      ),
    });

    const result = await tracer.traceClaim(CLAIM);

    expectNotKnown(result as never);
  });

  it("given failed taps recorded as 'involve_asia' and ' Involve ' > then both count toward the Involve 5031 claim", async () => {
    const { tracer, offerModel } = makeTracer({
      failedTaps: [
        failedTap({ partner: 'involve_asia' }),
        failedTap({
          partner: ' Involve ',
          occurred_at: new Date('2026-09-16T01:00:00.000Z'),
        }),
      ],
    });

    const result = await tracer.traceClaim(CLAIM);

    expect(offerModel.find).toHaveBeenCalledWith({
      offer_id: { $in: [5031] },
    });
    expect(result).toMatchObject({ found: false, failedTapCount: 2 });
  });
});

/** #3096 — a slow tap log must not flood the log once per claim on the list. */
describe('MissingOrderPartnerTracer failed-tap read warnings', () => {
  const brokenRead = () => {
    const broken = chain([]);
    broken.exec = jest
      .fn()
      .mockRejectedValue(new Error('operation exceeded time limit'));
    return broken;
  };

  it('given failed-tap reads failing in a burst > then warns once per minute with how many failed since the last warning', async () => {
    const { tracer, trackingTapModel } = makeTracer();
    trackingTapModel.find.mockImplementation(brokenRead);
    const now = jest.spyOn(Date, 'now');

    now.mockReturnValue(NOW);
    await tracer.traceClaim(CLAIM);
    now.mockReturnValue(NOW + 10_000);
    await tracer.traceClaim(CLAIM);
    now.mockReturnValue(NOW + 59_999);
    await tracer.traceClaim(CLAIM);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenLastCalledWith(
      'Claim trace could not read failed taps 1 time(s) since the last warning: operation exceeded time limit',
    );

    now.mockReturnValue(NOW + 60_000);
    await tracer.traceClaim(CLAIM);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(
      'Claim trace could not read failed taps 3 time(s) since the last warning: operation exceeded time limit',
    );
  });
});

describe('MissingOrderPartnerTracer.traceClaim given no claim', () => {
  it('answers the empty trace and reads nothing', async () => {
    const {
      tracer,
      offerModel,
      deeplinkModel,
      activationModel,
      trackingTapModel,
    } = makeTracer();

    const result = await tracer.traceClaim(undefined);

    expect(result).toMatchObject({ found: false });
    expect(offerModel.findById).not.toHaveBeenCalled();
    expect(offerModel.find).not.toHaveBeenCalled();
    expect(deeplinkModel.find).not.toHaveBeenCalled();
    expect(activationModel.find).not.toHaveBeenCalled();
    expect(trackingTapModel.find).not.toHaveBeenCalled();
    expect(trackingTapModel.findOne).not.toHaveBeenCalled();
  });
});

describe('MissingOrderPartnerTracer.traceClaim member and programme ids (#6402 Part 34)', () => {
  it("reads the claim's programme by its id as held, the links and failed taps by the member's ObjectId, and the receipts by the member's id as text", async () => {
    const {
      tracer,
      offerModel,
      deeplinkModel,
      activationModel,
      trackingTapModel,
    } = makeTracer({
      deeplinks: [
        {
          source: 'involve',
          offer_id: 5031,
          click_date: [new Date('2026-09-18T07:03:00.000Z')],
        },
      ],
    });

    await tracer.traceClaim(CLAIM);

    expect(offerModel.findById).toHaveBeenCalledWith(CLAIM_OFFER_ID);
    const [links] = deeplinkModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    const [receipts] = activationModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    const [taps] = trackingTapModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(links.user_id).toBeInstanceOf(Types.ObjectId);
    expect(String(links.user_id)).toBe(String(USER_ID));
    expect(receipts.user_id).toBe(USER_ID.toHexString());
    expect(taps.user_id).toBeInstanceOf(Types.ObjectId);
    expect(String(taps.user_id)).toBe(String(USER_ID));
  });
});
