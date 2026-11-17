import { Logger } from '@nestjs/common';

import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';

import { OPS_ALERT_EVENT_CATALOG } from './ops-alert-event.catalog';
import { shopOrdersWatchWindows } from './shop-orders-watch';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';

/** Thursday 29 Oct 2026, 07:30 Bangkok. */
const NOW = new Date('2026-10-29T00:30:00.000Z');
const BASELINE_START = '2026-10-05T17:00:00.000Z';
const RECENT_START = '2026-10-19T17:00:00.000Z';
const RECENT_END = '2026-10-26T17:00:00.000Z';
const SWITCH = 'SHOP_ORDERS_WATCH_ENABLED';

interface HarnessOptions {
  olderTap?: unknown;
  olderTapFails?: Error;
  tapBuckets?: unknown[];
  tapsFail?: Error;
  orderBuckets?: unknown[];
  ordersFail?: Error;
  offers?: unknown[];
  dispatch?: jest.Mock;
}

function harness(opts: HarnessOptions = {}) {
  const tapsCollection = {
    findOne: opts.olderTapFails
      ? jest.fn().mockRejectedValue(opts.olderTapFails)
      : jest
          .fn()
          .mockResolvedValue(
            'olderTap' in opts ? opts.olderTap : { _id: 'older' },
          ),
    aggregate: jest.fn().mockReturnValue({
      toArray: opts.tapsFail
        ? jest.fn().mockRejectedValue(opts.tapsFail)
        : jest.fn().mockResolvedValue(opts.tapBuckets ?? []),
    }),
  };
  // Mongoose chains: each builder returns the same query, so a test can read its options.
  const ordersQuery = {
    option: jest.fn(),
    exec: opts.ordersFail
      ? jest.fn().mockRejectedValue(opts.ordersFail)
      : jest.fn().mockResolvedValue(opts.orderBuckets ?? []),
  };
  ordersQuery.option.mockReturnValue(ordersQuery);
  const offersQuery = {
    select: jest.fn(),
    lean: jest.fn(),
    maxTimeMS: jest.fn(),
    exec: jest.fn().mockResolvedValue(opts.offers ?? []),
  };
  offersQuery.select.mockReturnValue(offersQuery);
  offersQuery.lean.mockReturnValue(offersQuery);
  offersQuery.maxTimeMS.mockReturnValue(offersQuery);
  const offerModel = {
    db: { collection: jest.fn().mockReturnValue(tapsCollection) },
    find: jest.fn().mockReturnValue(offersQuery),
  };
  const conversionModel = {
    aggregate: jest.fn().mockReturnValue(ordersQuery),
  };
  const dispatch =
    opts.dispatch ?? jest.fn().mockResolvedValue({ status: 'sent' });
  const runs = { recordRun: jest.fn().mockResolvedValue(undefined) };
  const service = new ShopOrdersWatchService(
    new MongoTapReportsAdapter(offerModel as never, conversionModel as never),
    { dispatch } as never,
    runs as never,
  );
  return {
    service,
    dispatch,
    runs,
    tapsCollection,
    offerModel,
    conversionModel,
    ordersQuery,
    offersQuery,
  };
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
    jest.restoreAllMocks();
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
      { name: 'MongoServerError', code: 2 },
    );
    const { service, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      tapsFail: refused,
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch taps read failed reason=missing_index code=2 name=MongoServerError',
    );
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

  it('given no programme at all > then noop, not nothing_judged', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness({ tapBuckets: [], orderBuckets: [] });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'noop',
      judged: 0,
      flagged: 0,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given more drops than the table holds > then it lists the 30 largest falls and counts them all', async () => {
    process.env[SWITCH] = '1';
    // Recent orders 600 to 630: the fewer left, the larger the fall.
    const ids = Array.from({ length: 31 }, (_, i) => 3000 + i);
    const { service, dispatch } = harness({
      tapBuckets: ids.map((id) => tapBucket('involve', id, 2000, 1000)),
      orderBuckets: ids.map((id, i) =>
        orderBucket('involve', id, 1660, 600 + i),
      ),
    });
    await expect(service.run(NOW)).resolves.toMatchObject({
      status: 'sent',
      flagged: 31,
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(30);
    expect(input.table.map((row: string[]) => row[3])).toEqual(
      Array.from({ length: 30 }, (_, i) => String(600 + i)),
    );
    expect(input.vars).toEqual({
      week: '20-10-2026 to 26-10-2026',
      count: '31',
      overflowCount: '1',
    });
    expect(input.batchSize).toBe(31);
  });

  it('given 31 drops and one with no orders at all > then that shop is listed, not cut with the small falls', async () => {
    process.env[SWITCH] = '1';
    // The 30 falls score z 5.7 to 6.5. The no-order shop scores 2.58, under 3,
    // and is flagged only by the zero-orders rule.
    const ids = Array.from({ length: 30 }, (_, i) => 3000 + i);
    const { service, dispatch } = harness({
      tapBuckets: [
        ...ids.map((id) => tapBucket('involve', id, 2000, 1000)),
        tapBucket('involve', 4000, 200, 100),
      ],
      orderBuckets: [
        ...ids.map((id, i) => orderBucket('involve', id, 1660, 600 + i)),
        orderBucket('involve', 4000, 20, 0, 'Quiet shop'),
      ],
    });
    await expect(service.run(NOW)).resolves.toMatchObject({
      status: 'sent',
      flagged: 31,
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(30);
    expect(input.table[0][1]).toBe('Quiet shop');
    expect(input.vars).toEqual({
      week: '20-10-2026 to 26-10-2026',
      count: '31',
      overflowCount: '1',
    });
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

  it('given a dry run with one flagged shop and one near miss > then both are logged with their counts, and nothing is sent', async () => {
    process.env[SWITCH] = 'dry-run';
    const { service, dispatch } = harness({
      tapBuckets: [
        tapBucket('involve', 1001, 2000, 1000),
        tapBucket('involve', 1002, 2000, 1000),
      ],
      orderBuckets: [
        orderBucket('involve', 1001, 1660, 630),
        orderBucket('involve', 1002, 1660, 700),
      ],
      offers: [
        {
          offer_id: 1001,
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          offer_name_display: 'Shopee',
        },
        {
          offer_id: 1002,
          source: 'involve',
          offer_name: 'Lazada TH - CPS',
          offer_name_display: 'Lazada',
        },
      ],
    });
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'dry_run',
      judged: 2,
      flagged: 1,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      'shop_orders_watch_flagged source=involve offer_id=1001 shop="Shopee" recent_taps=1000 recent_orders=630 expected=830.00 drop=0.24 z=5.67',
    );
    expect(log).toHaveBeenCalledWith(
      'shop_orders_watch_near_miss source=involve offer_id=1002 shop="Lazada" recent_taps=1000 recent_orders=700 expected=830.00 drop=0.16 z=3.68',
    );
  });

  it('given apply mode > then the flagged and near-miss lines are logged as in dry-run, and the email is sent', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness({
      tapBuckets: [
        tapBucket('involve', 1001, 2000, 1000),
        tapBucket('involve', 1002, 2000, 1000),
      ],
      orderBuckets: [
        orderBucket('involve', 1001, 1660, 630),
        orderBucket('involve', 1002, 1660, 700),
      ],
      offers: [
        {
          offer_id: 1001,
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          offer_name_display: 'Shopee',
        },
        {
          offer_id: 1002,
          source: 'involve',
          offer_name: 'Lazada TH - CPS',
          offer_name_display: 'Lazada',
        },
      ],
    });
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'sent',
      judged: 2,
      flagged: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'shop_orders_watch_flagged source=involve offer_id=1001 shop="Shopee" recent_taps=1000 recent_orders=630 expected=830.00 drop=0.24 z=5.67',
    );
    expect(log).toHaveBeenCalledWith(
      'shop_orders_watch_near_miss source=involve offer_id=1002 shop="Lazada" recent_taps=1000 recent_orders=700 expected=830.00 drop=0.16 z=3.68',
    );
  });

  it('given programmes but none judged (too few taps) > then nothing_judged with a warning, not noop', async () => {
    process.env[SWITCH] = '1';
    const { service, dispatch } = harness({
      tapBuckets: [
        tapBucket('involve', 1001, 50, 20),
        tapBucket('involve', 1002, 60, 25),
      ],
      orderBuckets: [
        orderBucket('involve', 1001, 30, 10),
        orderBucket('involve', 1002, 30, 12),
      ],
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'nothing_judged',
      judged: 0,
      flagged: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch mode=apply status=nothing_judged programmes=2',
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given the tap read runs out of time > then taps_unreadable, with the timeout reason logged', async () => {
    process.env[SWITCH] = '1';
    const expired = Object.assign(new Error('operation exceeded time limit'), {
      name: 'MongoServerError',
      code: 50,
    });
    const { service, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      tapsFail: expired,
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch taps read failed reason=timeout code=50 name=MongoServerError',
    );
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given a tap read error with a code this watch does not classify > then reason=other is logged, and nothing is sent', async () => {
    process.env[SWITCH] = '1';
    // Code 262 is neither 2 (missing index) nor 50 (timeout), so it is logged as other.
    const unclassified = Object.assign(new Error('read refused'), {
      name: 'MongoServerError',
      code: 262,
    });
    const { service, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      tapsFail: unclassified,
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch taps read failed reason=other code=262 name=MongoServerError',
    );
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('bounds the orders read and the shop-name lookup in time, as the tap reads are', async () => {
    process.env[SWITCH] = '1';
    const { service, ordersQuery, offersQuery } = harness(SHOPEE_FALL);
    await service.run(NOW);
    expect(ordersQuery.option).toHaveBeenCalledWith({ maxTimeMS: 60000 });
    expect(offersQuery.maxTimeMS).toHaveBeenCalledWith(60000);
  });

  it('given 45 drops and a table of 30 > then the subject counts all 45', async () => {
    process.env[SWITCH] = '1';
    const ids = Array.from({ length: 45 }, (_, i) => 3000 + i);
    const { service, dispatch } = harness({
      tapBuckets: ids.map((id) => tapBucket('involve', id, 2000, 1000)),
      orderBuckets: ids.map((id) => orderBucket('involve', id, 1660, 630)),
    });
    await expect(service.run(NOW)).resolves.toMatchObject({
      status: 'sent',
      flagged: 45,
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(30);
    expect(input.batchSize).toBe(45);
    expect(input.vars).toEqual({
      week: '20-10-2026 to 26-10-2026',
      count: '45',
      overflowCount: '15',
    });
    expect(
      OPS_ALERT_EVENT_CATALOG['ops.tracking.shop_orders_drop'].subject(
        input.vars,
      ),
    ).toBe('45 shop(s) got far fewer orders per tap');
  });

  it('PIN: the tap read and the order read split the 14 days before from the last 7 at the same moment', async () => {
    process.env[SWITCH] = '1';
    const { service, tapsCollection, conversionModel } = harness(SHOPEE_FALL);
    await service.run(NOW);
    const baselineStart = new Date(BASELINE_START);
    const recentStart = new Date(RECENT_START);
    const recentEnd = new Date(RECENT_END);
    expect(tapsCollection.aggregate.mock.calls[0][0]).toEqual([
      {
        $match: {
          result: 'success',
          occurred_at: { $gte: baselineStart, $lt: recentEnd },
          offer_id: { $type: 'number' },
        },
      },
      {
        $group: {
          _id: { source: '$partner', offer_id: '$offer_id' },
          baseline: {
            $sum: { $cond: [{ $lt: ['$occurred_at', recentStart] }, 1, 0] },
          },
          recent: {
            $sum: { $cond: [{ $gte: ['$occurred_at', recentStart] }, 1, 0] },
          },
        },
      },
    ]);
    expect(conversionModel.aggregate.mock.calls[0][0]).toEqual([
      {
        $match: {
          ...notASyntheticPayoutFilter,
          datetime_conversion: { $gte: baselineStart, $lt: recentEnd },
          offer_id: { $type: 'number' },
        },
      },
      {
        $group: {
          _id: {
            source: '$source',
            offer_id: '$offer_id',
            catalog_offer_source: '$catalog_offer_source',
            catalog_offer_id: '$catalog_offer_id',
          },
          baseline: {
            $sum: {
              $cond: [{ $lt: ['$datetime_conversion', recentStart] }, 1, 0],
            },
          },
          recent: {
            $sum: {
              $cond: [{ $gte: ['$datetime_conversion', recentStart] }, 1, 0],
            },
          },
          offer_name: { $max: '$offer_name' },
        },
      },
    ]);
  });

  it('PIN: the email lists the largest falls first, and equal scores by shop name', async () => {
    process.env[SWITCH] = '1';
    // Expected 830 each: 650 orders is z 5.10, 600 is 6.52, and 620 twice is 5.95 (a tie, broken by name).
    const { service, dispatch } = harness({
      tapBuckets: [5001, 5002, 5003, 5004].map((id) =>
        tapBucket('involve', id, 2000, 1000),
      ),
      orderBuckets: [
        orderBucket('involve', 5001, 1660, 650, 'Alpha'),
        orderBucket('involve', 5002, 1660, 600, 'Zulu'),
        orderBucket('involve', 5003, 1660, 620, 'Mike'),
        orderBucket('involve', 5004, 1660, 620, 'Echo'),
      ],
    });
    await expect(service.run(NOW)).resolves.toMatchObject({
      status: 'sent',
      flagged: 4,
    });
    const table = dispatch.mock.calls[0][0].table as string[][];
    expect(table.map((row) => row[1])).toEqual([
      'Zulu',
      'Echo',
      'Mike',
      'Alpha',
    ]);
  });

  it('PIN: a dry run logs the near miss and nothing about a shop that is ok', async () => {
    process.env[SWITCH] = 'dry-run';
    const { service, dispatch } = harness({
      tapBuckets: [1001, 1002, 1003].map((id) =>
        tapBucket('involve', id, 2000, 1000),
      ),
      orderBuckets: [
        orderBucket('involve', 1001, 1660, 630),
        orderBucket('involve', 1002, 1660, 700),
        orderBucket('involve', 1003, 1660, 820),
      ],
    });
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'dry_run',
      judged: 3,
      flagged: 1,
    });
    const lines = log.mock.calls.map((call) => String(call[0]));
    const nearMisses = lines.filter((line) =>
      line.startsWith('shop_orders_watch_near_miss'),
    );
    expect(nearMisses).toHaveLength(1);
    expect(nearMisses[0]).toContain('offer_id=1002');
    expect(lines.some((line) => line.includes('offer_id=1003'))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('PIN: a tap read error with no server code is logged as reason=other code=none, and nothing is sent', async () => {
    process.env[SWITCH] = '1';
    const { service, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      tapsFail: new Error('connection closed'),
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch taps read failed reason=other code=none name=Error',
    );
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('PIN: a refused older-tap read is taps_unreadable, not failed, and nothing else is read or sent', async () => {
    process.env[SWITCH] = 'dry-run';
    const refused = Object.assign(
      new Error('hint provided does not correspond to an existing index'),
      { name: 'MongoServerError', code: 2 },
    );
    const { service, tapsCollection, conversionModel, dispatch } = harness({
      ...SHOPEE_FALL,
      olderTapFails: refused,
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'taps_unreadable',
      judged: 0,
      flagged: 0,
    });
    expect(tapsCollection.aggregate).not.toHaveBeenCalled();
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'shop_orders_watch taps read failed reason=missing_index code=2 name=MongoServerError',
    );
  });

  it('given a dry run > then one run record is saved for the day, flagged first, then the near miss, then the rest', async () => {
    process.env[SWITCH] = 'dry-run';
    const { service, runs, dispatch } = harness({
      tapBuckets: [1001, 1002, 1003].map((id) =>
        tapBucket('involve', id, 2000, 1000),
      ),
      orderBuckets: [
        orderBucket('involve', 1001, 1660, 630),
        orderBucket('involve', 1002, 1660, 700),
        orderBucket('involve', 1003, 1660, 820),
      ],
    });
    await expect(service.run(NOW)).resolves.toEqual({
      status: 'dry_run',
      judged: 3,
      flagged: 1,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(runs.recordRun).toHaveBeenCalledTimes(1);
    const record = runs.recordRun.mock.calls[0][0];
    expect(record).toMatchObject({
      ranAt: NOW,
      mode: 'dry-run',
      status: 'dry_run',
      programmes: 3,
    });
    expect(record.windows).toEqual(shopOrdersWatchWindows(NOW));
    expect(
      record.rows.map((row: { verdict: string; offer_id: number }) => [
        row.verdict,
        row.offer_id,
      ]),
    ).toEqual([
      ['flagged', 1001],
      ['near_miss', 1002],
      ['ok', 1003],
    ]);
  });

  it('given several shops in each verdict > then the record keeps flagged first, then near misses, then the rest, each by score, whatever the programme order', async () => {
    process.env[SWITCH] = 'dry-run';
    // Recent orders on 1000 taps with 830 expected: 820 ok (z 0.28), 740 near
    // miss (z 2.55), 800 ok (z 0.85), 700 near miss (z 3.68), 630 flagged
    // (z 5.67). The programme order is not the saved order.
    const recent: Array<[number, number]> = [
      [1003, 820],
      [1004, 740],
      [1005, 800],
      [1002, 700],
      [1001, 630],
    ];
    const { service, runs } = harness({
      tapBuckets: recent.map(([id]) => tapBucket('involve', id, 2000, 1000)),
      orderBuckets: recent.map(([id, orders]) =>
        orderBucket('involve', id, 1660, orders),
      ),
    });
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    await service.run(NOW);
    expect(
      runs.recordRun.mock.calls[0][0].rows.map(
        (row: { verdict: string; offer_id: number }) => [
          row.verdict,
          row.offer_id,
        ],
      ),
    ).toEqual([
      ['flagged', 1001],
      ['near_miss', 1002],
      ['near_miss', 1004],
      ['ok', 1005],
      ['ok', 1003],
    ]);
    // The near-miss log lines keep the order they had before the record existed.
    const nearMissIds = log.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('shop_orders_watch_near_miss '))
      .map((line) => /offer_id=(\d+)/.exec(line)?.[1]);
    expect(nearMissIds).toEqual(['1004', '1002']);
  });

  it('given apply mode > then the run is saved as sent, with the same rows', async () => {
    process.env[SWITCH] = '1';
    const { service, runs, dispatch } = harness(SHOPEE_FALL);
    await service.run(NOW);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(runs.recordRun).toHaveBeenCalledTimes(1);
    expect(runs.recordRun.mock.calls[0][0]).toMatchObject({
      mode: 'apply',
      status: 'sent',
      programmes: 1,
    });
  });

  it('given the tap index is missing > then the run is saved as taps_unreadable with the reason, and no rows', async () => {
    process.env[SWITCH] = '1';
    const refused = Object.assign(
      new Error('hint provided does not correspond to an existing index'),
      { name: 'MongoServerError', code: 2 },
    );
    const { service, runs, dispatch } = harness({
      ...SHOPEE_FALL,
      olderTapFails: refused,
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await service.run(NOW);
    expect(runs.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'taps_unreadable',
        tapReadReason: 'missing_index',
        programmes: 0,
        rows: [],
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given the switch is off > then no run is saved', async () => {
    delete process.env[SWITCH];
    const { service, runs } = harness(SHOPEE_FALL);
    await service.run(NOW);
    expect(runs.recordRun).not.toHaveBeenCalled();
  });
});
