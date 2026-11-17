import { Logger } from '@nestjs/common';

import { shopOrdersWatchWindows } from './shop-orders-watch';
import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import {
  SHOP_ORDERS_WATCH_RUN_MAX_SHOPS,
  SHOP_ORDERS_WATCH_RUN_RETENTION_DAYS,
  ShopOrdersWatchRunsService,
} from './shop-orders-watch-runs.service';
import type {
  ShopOrdersWatchJudgedRow,
  ShopOrdersWatchRunRecord,
} from './shop-orders-watch-runs.service';

/** Thursday 29 Oct 2026, 00:30 Bangkok: the UTC date is still 28 Oct. */
const RUN_AT = new Date('2026-10-28T17:30:00.000Z');
const DAY = '2026-10-29';
const WINDOWS = shopOrdersWatchWindows(RUN_AT);

function judged(
  verdict: ShopOrdersWatchJudgedRow['verdict'],
  offerId: number,
  shop: string,
  recentOrders: number,
  z: number,
  dropShare: number,
): ShopOrdersWatchJudgedRow {
  return {
    source: 'involve',
    offer_id: offerId,
    shop,
    baselineTaps: 2000,
    recentTaps: 1000,
    baselineOrders: 1660,
    recentOrders,
    verdict,
    expected: 830,
    z,
    dropShare,
  };
}

/** The Shopee fall, a near miss, and a shop that is ok: 83% then 63% per tap. */
const THREE_ROWS: ShopOrdersWatchJudgedRow[] = [
  judged('flagged', 1001, 'Shopee', 630, 5.67, 0.241),
  judged('near_miss', 1002, 'Lazada', 700, 3.68, 0.157),
  judged('ok', 1003, 'Agoda', 820, 0.28, 0.012),
];

function recordOf(
  rows: ShopOrdersWatchJudgedRow[],
  extra: Partial<ShopOrdersWatchRunRecord> = {},
): ShopOrdersWatchRunRecord {
  return {
    ranAt: RUN_AT,
    mode: 'dry-run',
    status: 'dry_run',
    windows: WINDOWS,
    programmes: rows.length,
    rows,
    ...extra,
  };
}

const okRow = (i: number): ShopOrdersWatchJudgedRow =>
  judged('ok', 6000 + i, `Shop ${i}`, 820, 0.28, 0.012);

type Chain = {
  sort: jest.Mock;
  limit: jest.Mock;
  maxTimeMS: jest.Mock;
  lean: jest.Mock;
  exec: jest.Mock;
};

function chainOf(result: unknown, failure?: Error): Chain {
  const chain = {} as Chain;
  chain.sort = jest.fn().mockReturnValue(chain);
  chain.limit = jest.fn().mockReturnValue(chain);
  chain.maxTimeMS = jest.fn().mockReturnValue(chain);
  chain.lean = jest.fn().mockReturnValue(chain);
  chain.exec = failure
    ? jest.fn().mockRejectedValue(failure)
    : jest.fn().mockResolvedValue(result);
  return chain;
}

/** Chainable reads; the writes return `{ exec }` as Mongoose queries do. */
function runModel(
  opts: {
    replaceFails?: Error;
    pruneFails?: Error;
    list?: unknown[];
    one?: Record<string, unknown> | null;
  } = {},
) {
  const list = chainOf(opts.list ?? []);
  const one = chainOf(opts.one ?? null);
  const replaceExec = opts.replaceFails
    ? jest.fn().mockRejectedValue(opts.replaceFails)
    : jest.fn().mockResolvedValue({});
  const pruneExec = opts.pruneFails
    ? jest.fn().mockRejectedValue(opts.pruneFails)
    : jest.fn().mockResolvedValue({ deletedCount: 0 });
  const model = {
    find: jest.fn().mockReturnValue(list),
    findOne: jest.fn().mockReturnValue(one),
    replaceOne: jest.fn().mockReturnValue({ exec: replaceExec }),
    deleteMany: jest.fn().mockReturnValue({ exec: pruneExec }),
  };
  return { model, list, one };
}

const STORED_SHOPS = [
  {
    source: 'involve',
    offer_id: 1001,
    shop: 'Shopee',
    verdict: 'flagged',
    baseline_taps: 2000,
    baseline_orders: 1660,
    recent_taps: 1000,
    recent_orders: 630,
    expected: 830,
    drop: 0.24,
    z: 5.67,
  },
  {
    source: 'involve',
    offer_id: 1002,
    shop: 'Lazada',
    verdict: 'near_miss',
    baseline_taps: 2000,
    baseline_orders: 1660,
    recent_taps: 1000,
    recent_orders: 700,
    expected: 830,
    drop: 0.16,
    z: 3.68,
  },
];

describe('ShopOrdersWatchRunsService (#3133 F2)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('save', () => {
    it('keys one record by the Bangkok day, replaces the whole record, and counts the verdicts', async () => {
      const { model } = runModel();
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      await service.recordRun(recordOf(THREE_ROWS));

      expect(model.replaceOne).toHaveBeenCalledTimes(1);
      const [filter, doc, options] = model.replaceOne.mock.calls[0];
      expect(filter).toEqual({ _id: DAY });
      expect(options).toEqual({ upsert: true });
      expect(doc).toMatchObject({
        ran_at: RUN_AT,
        mode: 'dry-run',
        status: 'dry_run',
        programmes: 3,
        judged: 3,
        flagged: 1,
        near_misses: 1,
        baseline_start: WINDOWS.baselineStart,
        recent_start: WINDOWS.recentStart,
        recent_end: WINDOWS.recentEnd,
        shops_left_out: 0,
      });
      expect(doc.tap_read_reason).toBeUndefined();
      expect(doc.shops).toEqual([
        {
          source: 'involve',
          offer_id: 1001,
          shop: 'Shopee',
          verdict: 'flagged',
          baseline_taps: 2000,
          baseline_orders: 1660,
          recent_taps: 1000,
          recent_orders: 630,
          expected: 830,
          drop: 0.24,
          z: 5.67,
        },
        {
          source: 'involve',
          offer_id: 1002,
          shop: 'Lazada',
          verdict: 'near_miss',
          baseline_taps: 2000,
          baseline_orders: 1660,
          recent_taps: 1000,
          recent_orders: 700,
          expected: 830,
          drop: 0.16,
          z: 3.68,
        },
        expect.objectContaining({
          offer_id: 1003,
          verdict: 'ok',
        }),
      ]);
    });

    it('keeps the first 100 shops and counts the rest as left out', async () => {
      const { model } = runModel();
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );
      const rows = Array.from({ length: 105 }, (_, i) => okRow(i));

      await service.recordRun(recordOf(rows, { programmes: 105 }));

      const doc = model.replaceOne.mock.calls[0][1];
      expect(SHOP_ORDERS_WATCH_RUN_MAX_SHOPS).toBe(100);
      expect(doc.shops).toHaveLength(SHOP_ORDERS_WATCH_RUN_MAX_SHOPS);
      expect(doc.shops[0].shop).toBe('Shop 0');
      expect(doc.judged).toBe(105);
      expect(doc.shops_left_out).toBe(5);
    });

    it('stores the tap read reason only when there is one', async () => {
      const { model } = runModel();
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      await service.recordRun(
        recordOf([], {
          status: 'taps_unreadable',
          tapReadReason: 'missing_index',
          programmes: 0,
        }),
      );

      expect(model.replaceOne.mock.calls[0][1]).toMatchObject({
        status: 'taps_unreadable',
        tap_read_reason: 'missing_index',
        judged: 0,
        shops: [],
      });
    });

    it('then removes the days before 90 days back, by _id, using the Bangkok day', async () => {
      const { model } = runModel();
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      await service.recordRun(recordOf(THREE_ROWS));

      expect(SHOP_ORDERS_WATCH_RUN_RETENTION_DAYS).toBe(90);
      expect(model.deleteMany).toHaveBeenCalledWith({
        _id: { $lt: '2026-07-31' },
      });
    });

    it('given the save fails > then it warns with the error name, removes nothing, and does not throw', async () => {
      const { model } = runModel({
        replaceFails: Object.assign(new Error('write refused'), {
          name: 'MongoServerError',
        }),
      });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.recordRun(recordOf(THREE_ROWS)),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        `shop_orders_watch_run not saved day=${DAY} name=MongoServerError`,
      );
      expect(model.deleteMany).not.toHaveBeenCalled();
    });

    it('given the removal fails > then it warns, and the saved record stands', async () => {
      const { model } = runModel({
        pruneFails: Object.assign(new Error('timeout'), {
          name: 'MongoServerError',
        }),
      });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.recordRun(recordOf(THREE_ROWS)),
      ).resolves.toBeUndefined();
      expect(model.replaceOne).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'shop_orders_watch_run old runs not removed before=2026-07-31 name=MongoServerError',
      );
    });
  });

  describe('read', () => {
    const STORED_DAY = {
      _id: DAY,
      ran_at: RUN_AT,
      mode: 'dry-run',
      status: 'dry_run',
      programmes: 3,
      judged: 3,
      flagged: 1,
      near_misses: 1,
      baseline_start: WINDOWS.baselineStart,
      recent_start: WINDOWS.recentStart,
      recent_end: WINDOWS.recentEnd,
      shops: STORED_SHOPS,
      shops_left_out: 0,
    };
    const SUMMARY = {
      _id: DAY,
      ran_at: RUN_AT,
      mode: 'dry-run',
      status: 'dry_run',
      programmes: 3,
      judged: 3,
      flagged: 1,
      near_misses: 1,
    };

    it('with no day, lists the newest runs without shops and maps the newest run with partner labels, rates and the period', async () => {
      const { model, list, one } = runModel({
        list: [SUMMARY],
        one: STORED_DAY,
      });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      const report = await service.read();

      expect(model.find).toHaveBeenCalledWith({}, { shops: 0 });
      expect(list.sort).toHaveBeenCalledWith({ _id: -1 });
      expect(list.limit).toHaveBeenCalledWith(30);
      expect(list.maxTimeMS).toHaveBeenCalledWith(3000);
      expect(model.findOne).toHaveBeenCalledWith({ _id: DAY });
      expect(one.maxTimeMS).toHaveBeenCalledWith(3000);
      expect(report).toEqual({
        retention_days: 90,
        runs: [
          {
            day: DAY,
            ran_at: '2026-10-28T17:30:00.000Z',
            mode: 'dry-run',
            status: 'dry_run',
            programmes: 3,
            judged: 3,
            flagged: 1,
            near_misses: 1,
          },
        ],
        run: {
          day: DAY,
          ran_at: '2026-10-28T17:30:00.000Z',
          mode: 'dry-run',
          status: 'dry_run',
          programmes: 3,
          judged: 3,
          flagged: 1,
          near_misses: 1,
          period: '20-10-2026 to 26-10-2026',
          shops: [
            {
              partner: 'Involve Asia',
              offer_id: 1001,
              shop: 'Shopee',
              verdict: 'flagged',
              baseline_taps: 2000,
              baseline_orders: 1660,
              recent_taps: 1000,
              recent_orders: 630,
              expected: 830,
              drop: 0.24,
              z: 5.67,
              baseline_rate: '83%',
              recent_rate: '63%',
            },
            {
              partner: 'Involve Asia',
              offer_id: 1002,
              shop: 'Lazada',
              verdict: 'near_miss',
              baseline_taps: 2000,
              baseline_orders: 1660,
              recent_taps: 1000,
              recent_orders: 700,
              expected: 830,
              drop: 0.16,
              z: 3.68,
              baseline_rate: '83%',
              recent_rate: '70%',
            },
          ],
          shops_left_out: 0,
        },
      });
    });

    it('with a day, reads that day record even when it is not in the newest list', async () => {
      const { model } = runModel({
        list: [SUMMARY],
        one: {
          ...STORED_DAY,
          _id: '2026-10-27',
          status: 'taps_unreadable',
          tap_read_reason: 'missing_index',
          shops: [],
        },
      });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      const report = await service.read('2026-10-27');

      expect(model.findOne).toHaveBeenCalledWith({ _id: '2026-10-27' });
      expect(report.run).toMatchObject({
        day: '2026-10-27',
        status: 'taps_unreadable',
        tap_read_reason: 'missing_index',
        shops: [],
        shops_left_out: 0,
      });
      expect(report.runs).toHaveLength(1);
    });

    it('with no runs at all, returns run null and reads no detail', async () => {
      const { model } = runModel({ list: [] });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      await expect(service.read()).resolves.toEqual({
        retention_days: 90,
        runs: [],
        run: null,
      });
      expect(model.findOne).not.toHaveBeenCalled();
    });

    it('maps a malformed stored record defensively: counts to 0, unknown mode to dry-run, no period', async () => {
      const { model } = runModel({
        list: [],
        one: {
          ...STORED_DAY,
          mode: 'weird',
          flagged: 'x',
          judged: -1,
          tap_read_reason: 5,
          recent_start: 'bad',
          shops: [],
        },
      });
      const service = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(model as never),
      );

      const report = await service.read(DAY);

      expect(report.run).toMatchObject({
        mode: 'dry-run',
        flagged: 0,
        judged: 0,
        period: '',
      });
      expect(report.run).not.toHaveProperty('tap_read_reason');
    });
  });
});
