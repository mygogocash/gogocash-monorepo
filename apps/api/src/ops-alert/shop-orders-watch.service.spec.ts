import { ShopOrdersWatchService } from './shop-orders-watch.service';

/** Thursday 29 Oct 2026, 07:30 Bangkok. */
const NOW = new Date('2026-10-29T00:30:00.000Z');
const BASELINE_START = '2026-10-05T17:00:00.000Z';
const RECENT_START = '2026-10-19T17:00:00.000Z';
const RECENT_END = '2026-10-26T17:00:00.000Z';
const SWITCH = 'SHOP_ORDERS_WATCH_ENABLED';

interface HarnessOptions {
  olderTap?: unknown;
  tapBuckets?: unknown[];
  tapsFail?: Error;
  orderBuckets?: unknown[];
  ordersFail?: Error;
  offers?: unknown[];
  dispatch?: jest.Mock;
}

function harness(opts: HarnessOptions = {}) {
  const tapsCollection = {
    findOne: jest
      .fn()
      .mockResolvedValue('olderTap' in opts ? opts.olderTap : { _id: 'older' }),
    aggregate: jest.fn().mockReturnValue({
      toArray: opts.tapsFail
        ? jest.fn().mockRejectedValue(opts.tapsFail)
        : jest.fn().mockResolvedValue(opts.tapBuckets ?? []),
    }),
  };
  const offerModel = {
    db: { collection: jest.fn().mockReturnValue(tapsCollection) },
    find: jest.fn().mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve(opts.offers ?? []) }),
      }),
    }),
  };
  const conversionModel = {
    aggregate: jest.fn().mockReturnValue({
      exec: opts.ordersFail
        ? jest.fn().mockRejectedValue(opts.ordersFail)
        : jest.fn().mockResolvedValue(opts.orderBuckets ?? []),
    }),
  };
  const dispatch =
    opts.dispatch ?? jest.fn().mockResolvedValue({ status: 'sent' });
  const service = new ShopOrdersWatchService(
    conversionModel as never,
    offerModel as never,
    { dispatch } as never,
  );
  return { service, dispatch, tapsCollection, offerModel, conversionModel };
}

const tapBucket = (
  source: string,
  offerId: number,
  baseline: number,
  recent: number,
) => ({
  _id: { source, offer_id: offerId },
  baseline,
  recent,
});

const orderBucket = (
  source: string,
  offerId: number,
  baseline: number,
  recent: number,
  offerName?: string,
) => ({
  _id: {
    source,
    offer_id: offerId,
    catalog_offer_source: null,
    catalog_offer_id: null,
  },
  baseline,
  recent,
  ...(offerName ? { offer_name: offerName } : {}),
});

/** One programme with the Shopee fall: 83% orders per tap before, 63% now. */
const SHOPEE_FALL = {
  tapBuckets: [tapBucket('involve', 1001, 2000, 1000)],
  orderBuckets: [orderBucket('involve', 1001, 1660, 630, 'Shopee TH - CPS')],
  offers: [
    {
      offer_id: 1001,
      source: 'involve',
      offer_name: 'Shopee TH - CPS',
      offer_name_display: 'Shopee',
    },
  ],
};

describe('ShopOrdersWatchService (#3133 F2)', () => {
  const OLD_SWITCH = process.env[SWITCH];
  afterEach(() => {
    if (OLD_SWITCH === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = OLD_SWITCH;
  });

  it('PIN: given the switch is off > then it reads nothing and sends nothing', async () => {
    delete process.env[SWITCH];
    const { service, offerModel, conversionModel, dispatch } =
      harness(SHOPEE_FALL);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'disabled',
      judged: 0,
      flagged: 0,
    });
    expect(offerModel.db.collection).not.toHaveBeenCalled();
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reads taps through the tap index, bounded, and orders by purchase time, both over the two windows', async () => {
    process.env[SWITCH] = '1';
    const { service, tapsCollection, offerModel, conversionModel } =
      harness(SHOPEE_FALL);

    await service.run(NOW);

    expect(offerModel.db.collection).toHaveBeenCalledWith('tracking_taps');
    expect(tapsCollection.findOne).toHaveBeenCalledTimes(1);
    expect(tapsCollection.aggregate).toHaveBeenCalledTimes(1);
    expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
    const [olderFilter, olderOptions] = tapsCollection.findOne.mock.calls[0];
    expect(Object.keys(olderFilter)).toEqual(['result', 'occurred_at']);
    expect(olderFilter.result).toBe('success');
    expect(olderFilter.occurred_at.$lt.toISOString()).toBe(BASELINE_START);
    expect(olderOptions).toEqual({
      projection: { _id: 1 },
      hint: 'tracking_tap_result_time_v1',
      maxTimeMS: 60000,
    });

    const [tapPipeline, tapOptions] = tapsCollection.aggregate.mock.calls[0];
    expect(tapOptions).toEqual({
      hint: 'tracking_tap_result_time_v1',
      maxTimeMS: 60000,
    });
    const tapMatch = tapPipeline[0].$match;
    expect(tapMatch.result).toBe('success');
    expect(tapMatch.occurred_at.$gte.toISOString()).toBe(BASELINE_START);
    expect(tapMatch.occurred_at.$lt.toISOString()).toBe(RECENT_END);
    expect(tapMatch.offer_id).toEqual({ $type: 'number' });
    expect(tapPipeline[1].$group._id).toEqual({
      source: '$partner',
      offer_id: '$offer_id',
    });
    expect(
      tapPipeline[1].$group.recent.$sum.$cond[0].$gte[1].toISOString(),
    ).toBe(RECENT_START);

    const conversionPipeline = conversionModel.aggregate.mock.calls[0][0];
    const conversionMatch = conversionPipeline[0].$match;
    expect(conversionMatch.quest_synthetic_reward).toEqual({ $ne: true });
    expect(conversionMatch.datetime_conversion.$gte.toISOString()).toBe(
      BASELINE_START,
    );
    expect(conversionMatch.datetime_conversion.$lt.toISOString()).toBe(
      RECENT_END,
    );
    expect(conversionMatch.offer_id).toEqual({ $type: 'number' });
    expect(conversionPipeline[1].$group._id).toEqual({
      source: '$source',
      offer_id: '$offer_id',
      catalog_offer_source: '$catalog_offer_source',
      catalog_offer_id: '$catalog_offer_id',
    });
  });

  it('given the Shopee fall > then one email for the day lists it with its counts', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness(SHOPEE_FALL);

    await expect(service.run(NOW)).resolves.toEqual({
      status: 'sent',
      judged: 1,
      flagged: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.tracking.shop_orders_drop',
      occurrenceId: 'shop-orders-drop:2026-10-29',
      batchSize: 1,
      vars: { week: '20-10-2026 to 26-10-2026', count: '1' },
      table: [['Involve Asia', 'Shopee', '1000', '630', '830', '83%', '63%']],
    });
  });

  it('given dry-run > then it judges the same and sends nothing', async () => {
    process.env[SWITCH] = 'dry-run';
    const { service, dispatch } = harness(SHOPEE_FALL);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'dry_run',
      judged: 1,
      flagged: 1,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given no tap older than the 14-day window > then not_enough_history, and nothing else is read or sent', async () => {
    process.env[SWITCH] = '1';
    const { service, tapsCollection, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      olderTap: null,
    });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'not_enough_history',
      judged: 0,
      flagged: 0,
    });
    expect(tapsCollection.aggregate).not.toHaveBeenCalled();
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given the tap index is missing (the hinted read is refused) > then taps_unreadable, and nothing is sent', async () => {
    process.env[SWITCH] = '1';
    const refused = Object.assign(
      new Error('hint provided does not correspond to an existing index'),
      { name: 'MongoServerError' },
    );
    const { service, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      tapsFail: refused,
    });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given no drop > then noop and no email', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness({
      ...SHOPEE_FALL,
      orderBuckets: [orderBucket('involve', 1001, 1660, 820)],
    });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'noop',
      judged: 1,
      flagged: 0,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given more drops than the table holds > then it lists 30 and counts the rest', async () => {
    process.env[SWITCH] = '1';
    const ids = Array.from({ length: 31 }, (_, i) => 3000 + i);
    const { service, dispatch } = harness({
      tapBuckets: ids.map((id) => tapBucket('involve', id, 2000, 1000)),
      orderBuckets: ids.map((id) => orderBucket('involve', id, 1660, 630)),
    });
    await expect(service.run(NOW)).resolves.toMatchObject({
      status: 'sent',
      flagged: 31,
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(30);
    expect(input.vars).toEqual({
      week: '20-10-2026 to 26-10-2026',
      count: '30',
      overflowCount: '1',
    });
    expect(input.batchSize).toBe(31);
  });

  it('given a duplicate for the day or a failed send > then skipped or failed', async () => {
    process.env[SWITCH] = '1';
    const duplicate = harness({
      ...SHOPEE_FALL,
      dispatch: jest.fn().mockResolvedValue({ status: 'skipped_duplicate' }),
    });
    await expect(duplicate.service.run(NOW)).resolves.toMatchObject({
      status: 'skipped',
    });
    const failed = harness({
      ...SHOPEE_FALL,
      dispatch: jest.fn().mockResolvedValue({ status: 'failed' }),
    });
    await expect(failed.service.run(NOW)).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('given the orders read throws > then failed, and no email', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness({
      ...SHOPEE_FALL,
      ordersFail: new Error('mongo down'),
    });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'failed',
      judged: 0,
      flagged: 0,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
