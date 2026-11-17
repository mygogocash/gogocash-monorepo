import { MEMBER_CLAIM_ATTRIBUTION_SOURCE } from 'src/involve/claim-attach-unattributed';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import { MEMBER_TAG_PATTERN } from './untagged-orders';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';

type DayRow = {
  _id: { source: string; offer_id: number; day: string };
  count: number;
  offer_name: string;
};

function day(
  offerId: number,
  offerName: string,
  dayKey: string,
  count: number,
  source = 'involve',
): DayRow {
  return {
    _id: { source, offer_id: offerId, day: dayKey },
    count,
    offer_name: offerName,
  };
}

/**
 * #3130 slice C — the weekly untagged-order count per shop, and the alert.
 *
 * An untagged order reached the partner with no member tag, so the partner pays
 * GoGoCash and no member is credited. 62 of the 73 seen this year came in one
 * burst and nothing told the team; this is the count and the alarm.
 */
describe('UntaggedOrdersWeeklyService', () => {
  // Thursday 1 Oct 2026, 12:00 Bangkok: inside 2026-W40 (28 Sep to 4 Oct).
  const now = new Date('2026-10-01T05:00:00.000Z');
  const ENV_KEYS = [
    'UNTAGGED_ORDER_WEEKLY_THRESHOLD',
    'UNTAGGED_ORDER_ALERT_ENABLED',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function build(
    rows: DayRow[] | Error,
    dispatchStatus = 'sent',
    dispatch: jest.Mock = jest.fn().mockResolvedValue({
      status: dispatchStatus,
    }),
    offerRows: Array<{
      offer_id: number;
      source?: string;
      brand_id?: string | null;
    }> = [
      { offer_id: 5030, source: 'involve', brand_id: 'brand-lazada' },
      { offer_id: 7, source: 'involve', brand_id: 'brand-shopee' },
    ],
  ) {
    const exec =
      rows instanceof Error
        ? jest.fn().mockRejectedValue(rows)
        : jest.fn().mockResolvedValue(rows);
    const aggregate = jest.fn().mockReturnValue({ exec });
    const offerFind = jest.fn().mockReturnValue({
      lean: () => ({
        exec: () => Promise.resolve(offerRows),
      }),
    });
    const service = new UntaggedOrdersWeeklyService(
      new MongoAlertSweepsAdapter(
        { find: offerFind } as never,
        {} as never,
        { aggregate } as never,
      ),
      { dispatch } as never,
    );
    return { service, aggregate, dispatch, offerFind };
  }

  /**
   * The ops-alert ledger as `OpsAlertService.dispatch` uses it: the first
   * dispatch of an occurrence id claims it and sends, every later one is a
   * duplicate. Shared across sweeps, like the real collection.
   */
  function ledger() {
    const claimed = new Set<string>();
    const sent: Array<{ occurrenceId: string; table: string[][] }> = [];
    const dispatch = jest.fn(
      async (input: { occurrenceId: string; table: string[][] }) => {
        if (claimed.has(input.occurrenceId)) {
          return { status: 'skipped_duplicate' };
        }
        claimed.add(input.occurrenceId);
        sent.push({ occurrenceId: input.occurrenceId, table: input.table });
        return { status: 'sent' };
      },
    );
    return { dispatch, sent };
  }

  // Lazada Talent: 6 this week (Mon + Thu), 1 last week.
  // Shopee: 3 on Sunday 27 Sep, which is LAST week on the Bangkok calendar.
  const burst = [
    day(5030, 'Lazada Talent', '2026-09-28', 4),
    day(5030, 'Lazada Talent', '2026-10-01', 2),
    day(5030, 'Lazada Talent', '2026-09-22', 1),
    day(7, 'Shopee TH', '2026-09-27', 3),
  ];

  describe('weeklyReport', () => {
    it('reads only orders with no member tag, grouped by the Bangkok day', async () => {
      const { service, aggregate } = build([]);
      await service.weeklyReport(now, 12);

      const [pipeline] = aggregate.mock.calls[0];
      expect(pipeline[0]).toEqual({
        $match: {
          aff_sub1: { $not: MEMBER_TAG_PATTERN },
          // A member recovered by a missing-order claim (#3103) still arrived
          // untagged, so it still counts.
          $or: [
            { user_id: null },
            { attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE },
          ],
          // 12 weeks shown plus the week before the oldest, for its trend:
          // Monday 6 Jul 2026 00:00 Bangkok up to Monday 5 Oct 00:00 Bangkok.
          // The bound is what keeps the read on `datetime_conversion_1`.
          datetime_conversion: {
            $gte: new Date('2026-07-05T17:00:00.000Z'),
            $lt: new Date('2026-10-04T17:00:00.000Z'),
          },
        },
      });
      expect(pipeline[1].$group._id.day.$dateToString).toEqual({
        format: '%Y-%m-%d',
        date: '$datetime_conversion',
        timezone: 'Asia/Bangkok',
      });
    });

    it('adds the days into ISO weeks per shop, with the week before for the trend', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      expect(report.rows).toEqual([
        {
          week: '2026-W40',
          network: 'Involve Asia',
          offer_id: 5030,
          shop: 'Lazada Talent',
          count: 6,
          previous_count: 1,
          brand_page_id: 'brand-lazada',
        },
        {
          week: '2026-W39',
          network: 'Involve Asia',
          offer_id: 7,
          shop: 'Shopee TH',
          count: 3,
          previous_count: 0,
          brand_page_id: 'brand-shopee',
        },
        {
          week: '2026-W39',
          network: 'Involve Asia',
          offer_id: 5030,
          shop: 'Lazada Talent',
          count: 1,
          previous_count: 0,
          brand_page_id: 'brand-lazada',
        },
      ]);
    });

    it('leaves brand_page_id null when the offer has no brand (#4201)', async () => {
      const { service } = build(burst, 'sent', undefined, [
        { offer_id: 5030, source: 'involve', brand_id: null },
        { offer_id: 7, source: 'involve', brand_id: 'brand-shopee' },
      ]);
      const report = await service.weeklyReport(now, 12);
      expect(
        report.rows.find((row) => row.offer_id === 5030)?.brand_page_id,
      ).toBeNull();
      expect(report.rows.find((row) => row.offer_id === 7)?.brand_page_id).toBe(
        'brand-shopee',
      );
    });

    it('lists every week newest first, quiet ones included, with a total', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      expect(report.weeks).toHaveLength(12);
      expect(report.weeks[0]).toEqual({
        week: '2026-W40',
        starts_on: '2026-09-28',
        ends_on: '2026-10-04',
        total: 6,
        in_progress: true,
      });
      expect(report.weeks[1]).toEqual({
        week: '2026-W39',
        starts_on: '2026-09-21',
        ends_on: '2026-09-27',
        total: 4,
        in_progress: false,
      });
      expect(report.weeks[11]).toMatchObject({ week: '2026-W29', total: 0 });
    });

    it('does not list a shop for the extra week it only reads for the trend', async () => {
      const { service } = build([day(9, 'Agoda', '2026-07-06', 2)]);
      const report = await service.weeklyReport(now, 12);

      expect(report.rows).toEqual([]);
    });

    it('keeps the same offer id apart on two networks', async () => {
      const { service } = build([
        day(42, 'Shop A', '2026-09-29', 1, 'involve'),
        day(42, 'Shop A', '2026-09-29', 2, 'optimise'),
      ]);
      const report = await service.weeklyReport(now, 1);

      expect(report.rows.map((r) => [r.network, r.count])).toEqual([
        ['Optimise', 2],
        ['Involve Asia', 1],
      ]);
    });

    it('carries counts only: no order number, no member id, no tag', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      for (const row of report.rows) {
        expect(Object.keys(row).sort()).toEqual([
          'brand_page_id',
          'count',
          'network',
          'offer_id',
          'previous_count',
          'shop',
          'week',
        ]);
      }
      expect(JSON.stringify(report)).not.toMatch(
        /conversion_id|user_id|aff_sub/,
      );
    });

    it('reports the alert level and whether the alert email is switched on', async () => {
      const { service } = build([]);
      expect(await service.weeklyReport(now, 1)).toMatchObject({
        timezone: 'Asia/Bangkok',
        threshold: 5,
        alert_enabled: false,
      });

      // `true` is not the switch: only the literal `1` turns the email on.
      process.env.UNTAGGED_ORDER_ALERT_ENABLED = 'true';
      expect(await service.weeklyReport(now, 1)).toMatchObject({
        alert_enabled: false,
      });

      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = '8';
      process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
      expect(await service.weeklyReport(now, 1)).toMatchObject({
        threshold: 8,
        alert_enabled: true,
      });
    });

    it('shows the counts whether or not the alert email is on', async () => {
      const { service, aggregate } = build(burst);
      const report = await service.weeklyReport(now, 12);

      expect(aggregate).toHaveBeenCalledTimes(1);
      expect(report.alert_enabled).toBe(false);
      expect(report.rows).toHaveLength(3);
    });
  });

  describe('sweepAndAlert', () => {
    beforeEach(() => {
      process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
    });

    it('reads and sends nothing while the switch is off', async () => {
      delete process.env.UNTAGGED_ORDER_ALERT_ENABLED;
      const { service, aggregate, dispatch } = build(burst);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 0,
        status: 'disabled',
      });
      expect(aggregate).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('sends nothing when no shop reached the alert level', async () => {
      const { service, dispatch } = build([
        day(7, 'Shopee TH', '2026-09-29', 4),
      ]);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 0,
        status: 'noop',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('alerts once for the week, listing each shop at or over the level', async () => {
      const { service, aggregate, dispatch } = build(burst);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'sent',
      });
      // This week and last week only.
      expect(aggregate.mock.calls[0][0][0].$match.datetime_conversion).toEqual({
        $gte: new Date('2026-09-13T17:00:00.000Z'),
        $lt: new Date('2026-10-04T17:00:00.000Z'),
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      const input = dispatch.mock.calls[0][0];
      expect(input).toMatchObject({
        event: 'ops.conversion.untagged_orders',
        vars: {
          count: '1',
          threshold: '5',
          week: '28-09-2026 to 04-10-2026',
        },
        table: [['Involve Asia', 'Lazada Talent', '6', '1']],
        batchSize: 1,
      });
      // One claim per shop per week: the partner source and its offer id.
      expect(input.occurrenceId).toBe('untagged-orders:2026-W40:involve:5030');
    });

    it('alerts a shop at most once per week, even when another shop crosses later', async () => {
      const { dispatch, sent } = ledger();

      // Morning 1: Lazada Talent crosses the level.
      await build(burst, 'sent', dispatch).service.sweepAndAlert(now);
      // Morning 2: Lazada Talent keeps growing; nothing new to say.
      const grown = [...burst, day(5030, 'Lazada Talent', '2026-10-02', 5)];
      await expect(
        build(grown, 'sent', dispatch).service.sweepAndAlert(now),
      ).resolves.toEqual({ shops: 1, status: 'skipped' });
      // Morning 3: TikTok Shop crosses too. Only TikTok Shop is emailed.
      const joined = [...grown, day(11, 'TikTok Shop', '2026-09-30', 5)];
      await expect(
        build(joined, 'sent', dispatch).service.sweepAndAlert(now),
      ).resolves.toEqual({ shops: 2, status: 'sent' });

      expect(sent).toEqual([
        {
          occurrenceId: 'untagged-orders:2026-W40:involve:5030',
          table: [['Involve Asia', 'Lazada Talent', '6', '1']],
        },
        {
          occurrenceId: 'untagged-orders:2026-W40:involve:11',
          table: [['Involve Asia', 'TikTok Shop', '5', '0']],
        },
      ]);
      for (const call of dispatch.mock.calls) {
        expect(call[0]).toMatchObject({
          vars: { count: '1' },
          batchSize: 1,
        });
      }
    });

    it('alerts the same shop again in a new week', async () => {
      const { dispatch, sent } = ledger();
      await build(burst, 'sent', dispatch).service.sweepAndAlert(now);
      // Thursday 8 Oct 2026, Bangkok: 2026-W41.
      const nextWeek = new Date('2026-10-08T05:00:00.000Z');
      await build(
        [...burst, day(5030, 'Lazada Talent', '2026-10-06', 5)],
        'sent',
        dispatch,
      ).service.sweepAndAlert(nextWeek);

      expect(sent.map((alert) => alert.occurrenceId)).toEqual([
        'untagged-orders:2026-W40:involve:5030',
        'untagged-orders:2026-W41:involve:5030',
      ]);
    });

    it('claims the same offer id separately on two networks', async () => {
      const { service, dispatch } = build([
        day(42, 'Shop A', '2026-09-29', 5, 'involve'),
        day(42, 'Shop A', '2026-09-29', 6, 'optimise'),
      ]);
      await service.sweepAndAlert(now);

      expect(
        dispatch.mock.calls.map((call) => call[0].occurrenceId).sort(),
      ).toEqual([
        'untagged-orders:2026-W40:involve:42',
        'untagged-orders:2026-W40:optimise:42',
      ]);
    });

    it('checks last week too, so orders that arrived late still alert', async () => {
      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = '3';
      const { service, dispatch } = build(burst);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 2,
        status: 'sent',
      });
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(dispatch.mock.calls[1][0]).toMatchObject({
        occurrenceId: 'untagged-orders:2026-W39:involve:7',
        vars: { count: '1', threshold: '3', week: '21-09-2026 to 27-09-2026' },
        table: [['Involve Asia', 'Shopee TH', '3', '0']],
      });
    });

    it('falls back to 5 when the level setting is unusable', async () => {
      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = 'five';
      const { service, dispatch } = build(burst);

      await service.sweepAndAlert(now);
      expect(dispatch.mock.calls[0][0].vars.threshold).toBe('5');
    });

    it('reports a duplicate as skipped', async () => {
      const { service } = build(burst, 'skipped_duplicate');
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'skipped',
      });
    });

    // The other ops alerts' mapping (#3133): no ops mailbox is a skip, a
    // transport failure is a failure.
    it('reports a missing ops mailbox as skipped', async () => {
      const { service } = build(burst, 'skipped_not_configured');
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'skipped',
      });
    });

    it('reports an unsent alert as failed', async () => {
      const { service } = build(burst, 'failed');
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'failed',
      });
    });

    it('never throws when the read fails', async () => {
      const { service, dispatch } = build(new Error('mongo down'));
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 0,
        status: 'failed',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    // #6401 Part 7: the read moved behind the port, and each failure must
    // still log the one line it always did.
    describe('what it logs', () => {
      it('logs one error line with the stack when the read fails, and nothing else on any channel', async () => {
        const { service } = build(new Error('mongo down'));
        const capture = captureEveryLog();
        try {
          await service.sweepAndAlert(now);

          expect(capture.calls).toEqual([
            {
              via: 'Logger.prototype.error',
              args: [
                'Untagged-order alert failed.',
                expect.stringContaining('mongo down'),
              ],
            },
          ]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      });

      it('logs one warning for an alert that was not sent, naming the week and the shop', async () => {
        const { service } = build(burst, 'failed');
        const capture = captureEveryLog();
        try {
          await service.sweepAndAlert(now);

          expect(capture.calls).toEqual([
            {
              via: 'Logger.prototype.warn',
              args: [
                'Untagged-order alert not sent (failed) week=2026-W40 offer=5030',
              ],
            },
          ]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      });
    });
  });
});
